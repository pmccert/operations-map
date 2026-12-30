(() => {
  const FEED_URL = 'https://us-central1-pmc-cert.cloudfunctions.net/sheet-to-streetname-geojson/2PACX-1vT719vFArFwlhRhWKZUgg65gXv_IfY7_UPdL2lJvsNuM6oV-UgixathW-U5pFnaoMXjyKr1aCggR2As?location_column=Street&sheet=Street%20Status&range=%27Street%20Status%27%21A1%3AF';
  const REFRESH_INTERVAL_MS = 60000; // One minute between feed checks.
  const ROAD_WEIGHT = 4; // Default road stroke width in pixels.
  const PLOWED_DASH = '12 8'; // Eight-pixel gaps stay wider than the four-pixel round stroke.
  const UNPLOWED_DASH = '4 10'; // Ten-pixel gaps stay wider than the six-pixel round stroke.
  const UNPLOWED_WEIGHT = 6; // Wider stroke distinguishes unplowed roads without color.
  const ICY_WEIGHT = 6; // Solid core of an icy or hazardous road.
  const OUTLINE_WEIGHT = 7; // Wide enough for the SVG filter to cut out the center.
  const UNKNOWN_WEIGHT = 2; // Thin stroke for roads without a recognized status.
  const CINDER_DASH = '0 20'; // Zero-length round dashes form circular dots on a twenty-pixel repeat.
  const CINDER_HALO_WEIGHT = 8; // White backing extends one and a half pixels around large dots.
  const CINDER_WEIGHT = 5; // Five-pixel charcoal dots form the larger grains.
  const CINDER_SMALL_WEIGHT = 3; // Three-pixel dots alternate with the larger grains.
  const CINDER_SMALL_HALO_WEIGHT = 6; // White backing extends one and a half pixels around small dots.
  const CINDER_STROKES = [
    { color: '#ffffff', weight: CINDER_HALO_WEIGHT, lineCap: 'round', dashArray: CINDER_DASH, dashOffset: '0' },
    { color: '#ffffff', weight: CINDER_SMALL_HALO_WEIGHT, lineCap: 'round', dashArray: CINDER_DASH,
      dashOffset: '-10' }, // Center the small-dot backing halfway through the twenty-pixel repeat.
    { color: '#1e293b', weight: CINDER_WEIGHT, lineCap: 'round', dashArray: CINDER_DASH, dashOffset: '0' },
    { color: '#1e293b', weight: CINDER_SMALL_WEIGHT, lineCap: 'round', dashArray: CINDER_DASH,
      dashOffset: '-10' } // Shift small grains ten pixels along the road.
  ];
  const ICY_COLOR = '#d55e00'; // Orange shared by the icy road core and its spikes.
  const ICY_SPIKE_WEIGHT = 16; // Spikes reach five pixels beyond each side of the six-pixel core.
  // Drawn beneath the road: butt-capped two-pixel dashes read as spikes on an eight-pixel repeat.
  const ICY_SPIKES = { color: ICY_COLOR, weight: ICY_SPIKE_WEIGHT, lineCap: 'butt', dashArray: '2 6',
    className: 'snowplow-spikes' };
  const STYLES = new Map([
    ['clear', { label: 'Clear', color: '#009e73' }],
    ['plowed', { label: 'Plowed', color: '#003b8e', dashArray: PLOWED_DASH }],
    ['unplowed', { label: 'Unplowed', color: '#8b0000', weight: UNPLOWED_WEIGHT, dashArray: UNPLOWED_DASH }],
    ['icy/hazardous', { label: 'Icy / hazardous', color: ICY_COLOR, weight: ICY_WEIGHT, spikes: true }],
    ['cindered', { label: 'Cindered', color: '#003b8e', dashArray: '1 8' }],
    ['not serviceable', { label: 'Not serviceable', color: '#000000', weight: OUTLINE_WEIGHT, className: 'snowplow-road-outline' }],
    ['unknown', { label: 'Unknown status', color: '#808080', weight: UNKNOWN_WEIGHT, dashArray: '12 6' }]
  ]);

  /**
   * Resolve any feed status to its catalog style, using Unknown for unrecognized values.
   * @sideEffects None.
   */
  function statusStyle(status) {
    const key = typeof status === 'string' ? status.trim().toLowerCase().replace(/\s*\/\s*/, '/') : '';
    return STYLES.get(key === 'not servicable' ? 'not serviceable' : key) || STYLES.get('unknown');
  }

  /**
   * Read the independent YES/NO column, preserving legacy Cindered statuses only when the column is absent.
   * @post Blank or unrecognized values are Unknown, never inferred from a treatment date.
   * @sideEffects None.
   */
  function cinderStatus(properties) {
    if (!Object.hasOwn(properties, 'Cindered')) {
      return typeof properties.Status === 'string' && properties.Status.trim().toLowerCase() === 'cindered' ? 'Yes' : 'Unknown';
    }
    const value = typeof properties.Cindered === 'string' ? properties.Cindered.trim().toLowerCase() : '';
    return value === 'yes' ? 'Yes' : value === 'no' ? 'No' : 'Unknown';
  }

  /**
   * Resolve road condition separately from treatment; Cindered is a legacy status only without its own column.
   * @post Unrecognized conditions remain Unknown even if treatment is YES.
   * @sideEffects None.
   */
  function roadStyle(properties) {
    const style = statusStyle(properties.Status);
    return Object.hasOwn(properties, 'Cindered') && style === STYLES.get('cindered')
      ? STYLES.get('unknown') : style;
  }

  /**
   * Validate decoded feed data before replacing displayed roads.
   * @returns {object} The input FeatureCollection, allowing null geometry for unmapped streets.
   * @throws {Error} If a feature lacks a street name or its non-null geometry is not a valid WGS84 line.
   */
  function validateGeoJson(data) {
    if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
      throw new Error('Expected a street GeoJSON FeatureCollection.');
    }
    data.features.forEach((feature, index) => {
      const geometry = feature?.geometry;
      const lines = geometry?.type === 'LineString' ? [geometry.coordinates]
        : geometry?.type === 'MultiLineString' ? geometry.coordinates : null;
      const validLines = Array.isArray(lines) && lines.length &&
        lines.every(line => Array.isArray(line) && line.length >= 2 &&
          line.every(position => Array.isArray(position) && position.length >= 2 &&
            position.every(Number.isFinite) && Math.abs(position[0]) <= 180 && Math.abs(position[1]) <= 90));
      if (feature?.type !== 'Feature' || typeof feature.properties?.Street !== 'string' ||
          !feature.properties.Street.trim() || (geometry !== null && !validLines)) {
        throw new Error(`Invalid street or line geometry in snowplow feature ${index + 1}.`);
      }
    });
    return data;
  }

  /**
   * Return independent street detail fields for popups, accessible names, and the text alternative.
   * @pre Properties belong to a validated street feature.
   * @post Required status fields are explicit; absent dates and times are empty, not inferred.
   * @sideEffects None.
   */
  function streetFields(properties) {
    return [
      ['Status', roadStyle(properties).label],
      ['Cindered', cinderStatus(properties)],
      ['Date plowed', properties['Date Plowed'] ?? properties['Date plowed'] ?? properties.Plowed],
      ['Date cindered', properties['Date Cindered']],
      ['Time updated', properties['Time updated'] ?? properties.Time]
    ];
  }

  /**
   * Build a detached popup from validated street properties using text nodes for all feed values.
   * @returns {HTMLElement} The popup content; missing or blank optional values are omitted.
   */
  function streetPopup(properties) {
    const { Street } = properties;
    const popup = document.createElement('div');
    popup.className = 'incident-popup';
    const title = document.createElement('strong');
    title.textContent = Street.trim();
    popup.append(title);
    for (const [label, value] of streetFields(properties)) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const heading = document.createElement('strong');
      heading.textContent = `${label}:`;
      popup.append(document.createElement('br'), heading, ` ${value.trim()}`);
    }
    return popup;
  }

  /**
   * Build a semantic, non-spatial alternative containing every reported street, including unmapped ones.
   * @pre The document exists; data is a decoded street FeatureCollection.
   * @post Returns a detached table with scoped headers and decorative icons for Clear, Plowed,
   * Icy / hazardous, and Yes cindering.
   * Text labels remain available if icon fonts fail; source text is never parsed as HTML.
   * @throws {Error} If the feed violates the street GeoJSON contract.
   */
  function streetTable(data) {
    validateGeoJson(data);
    const table = document.createElement('table');
    table.className = 'snowplow-street-table';
    const caption = document.createElement('caption');
    caption.textContent = data.features.length ? 'Reported street conditions and treatment' : 'No streets reported.';
    const head = document.createElement('thead');
    const headings = document.createElement('tr');
    for (const label of ['Street', 'Status', 'Cindered', 'Date plowed', 'Date cindered', 'Time updated', 'Map geometry']) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = label;
      headings.append(cell);
    }
    head.append(headings);
    const body = document.createElement('tbody');
    for (const feature of data.features) {
      const row = document.createElement('tr');
      const name = document.createElement('th');
      name.scope = 'row';
      name.textContent = feature.properties.Street.trim();
      row.append(name);
      for (const [label, value] of [...streetFields(feature.properties),
        ['Map geometry', feature.geometry === null ? 'Unavailable' : 'Available']]) {
        const cell = document.createElement('td');
        cell.textContent = typeof value === 'string' && value.trim() ? value.trim() : 'Not reported';
        const iconClass = (label === 'Cindered' && value === 'Yes') || (label === 'Status' && value === 'Clear') ? 'fa-check'
          : label === 'Status' && value === 'Plowed' ? 'fa-snowplow'
            : label === 'Status' && value === 'Icy / hazardous' ? 'fa-triangle-exclamation' : '';
        if (iconClass) {
          const icon = document.createElement('i');
          icon.className = `fa-solid ${iconClass}`;
          icon.setAttribute('aria-hidden', 'true');
          cell.append(icon);
        }
        row.append(cell);
      }
      body.append(row);
    }
    table.append(caption, head, body);
    return table;
  }

  /**
   * Bind a text popup and keyboard-operable SVG road without intercepting map navigation keys.
   * @pre The road is a Leaflet path for a validated feature.
   * @post Enter/Space open details, Escape closes them, and focus has a full textual street description.
   * @sideEffects Registers layer events and assigns SVG accessibility attributes after each addition.
   */
  function bindStreetDetails(feature, road) {
    road.bindPopup(streetPopup(feature.properties));
    road.on('add', () => {
      const path = road.getElement();
      path.setAttribute('tabindex', '0');
      path.setAttribute('role', 'button');
      path.setAttribute('aria-label', [feature.properties.Street.trim(), ...streetFields(feature.properties)
        .filter(([, value]) => typeof value === 'string' && value.trim())
        .map(([label, value]) => `${label}: ${value.trim()}`)].join('. '));
      path.onkeydown = event => {
        if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') road.closePopup();
        else road.openPopup();
      };
    });
  }

  /**
   * Install the stroke filters once per document before displaying the overlay or legend.
   * @pre The document body exists.
   * @sideEffects Adds hidden SVG definitions; the road filter region is synced by Leaflet events.
   */
  function installOutlineFilters() {
    if (document.getElementById('snowplow-road-outline-filter')) return;
    // Bounding-box units would give horizontal or vertical roads a zero-size filter region.
    document.body.insertAdjacentHTML('afterbegin', `
      <svg width="0" height="0" style="position: absolute;" aria-hidden="true" focusable="false">
        <defs>
          <filter id="snowplow-road-outline-filter" filterUnits="userSpaceOnUse" x="0" y="0" width="0" height="0">
            <feMorphology in="SourceAlpha" operator="erode" radius="1.5" result="center" />
            <feComposite in="SourceGraphic" in2="center" operator="out" />
          </filter>
          <filter id="snowplow-legend-outline-filter" filterUnits="userSpaceOnUse" x="0" y="0" width="28" height="18">
            <feMorphology in="SourceAlpha" operator="erode" radius="1.5" result="center" />
            <feComposite in="SourceGraphic" in2="center" operator="out" />
          </filter>
        </defs>
      </svg>`);
  }

  /**
   * Render a decorative SVG sample from a trusted built-in legend style, not from feed data.
   * @returns {string} Markup with no accessible name; the adjacent label names the status.
   */
  function legendSwatch(style) {
    const treatment = style.cinderOverlay ? CINDER_STROKES.map(stroke => `
      <line x1="4" y1="9" x2="24" y2="9" stroke="${stroke.color}" stroke-width="${stroke.weight}"
        stroke-linecap="${stroke.lineCap}" stroke-dasharray="${stroke.dashArray}"
        stroke-dashoffset="${stroke.dashOffset}" />`).join('') : '';
    const spikes = style.spikes ? `
      <line x1="4" y1="9" x2="24" y2="9" stroke="${ICY_SPIKES.color}" stroke-width="${ICY_SPIKES.weight}"
        stroke-linecap="${ICY_SPIKES.lineCap}" stroke-dasharray="${ICY_SPIKES.dashArray}" />` : '';
    return `<svg class="legend-line-swatch" width="28" height="18" aria-hidden="true" focusable="false">${spikes}
      <line x1="4" y1="9" x2="24" y2="9" stroke="${style.color}"
        stroke-width="${style.weight ?? ROAD_WEIGHT}" stroke-linecap="round"
        stroke-dasharray="${style.dashArray || 'none'}" class="${style.className || ''}" />
      ${treatment}
    </svg>`;
  }

  /**
   * Return fresh copies of the built-in legend styles and prepare their SVG filters.
   * @pre The document body exists; Leaflet is not required.
   */
  function legendItems() {
    installOutlineFilters();
    // Status-only Cindered records and the separate Cindered column draw differently, so list both.
    return Array.from(STYLES).flatMap(([key, style]) => key !== 'cindered' ? [{ ...style, lineSwatch: true }] : [
      { ...style, label: 'Cindered (status only)', lineSwatch: true, statusOnly: true },
      { label: 'Cindered (gritty dots over any status)', color: style.color, lineSwatch: true, cinderOverlay: true }
    ]);
  }

  /**
   * Sync the shared road outline filter to a map's SVG viewport after rendering, pan, or zoom.
   * @pre The map has an overlay pane and outline filter definitions have been installed.
   * @post No change until Leaflet creates its renderer SVG.
   * @sideEffects Updates only the road filter region, including horizontal and vertical line coverage.
   */
  function syncOutlineFilter(map) {
    const viewBox = map.getPane('overlayPane').querySelector('svg')?.viewBox.baseVal;
    const filter = document.getElementById('snowplow-road-outline-filter');
    if (!viewBox || !filter) return;
    ['x', 'y', 'width', 'height'].forEach(name => filter.setAttribute(name, String(viewBox[name])));
  }

  /**
   * Build validated roads with cindering dots above, and icy spikes below, the status strokes.
   * @pre Leaflet and the document body exist; data is a decoded FeatureCollection.
   * @post Returns a detached layer; decorative strokes are noninteractive and share the base geometry.
   * @invariant Spikes are created before base roads so Leaflet paints them underneath.
   * @throws {Error} If the input violates the street GeoJSON contract.
   */
  function createPreview(data) {
    installOutlineFilters();
    const validated = validateGeoJson(data);
    const mapped = { ...validated, features: validated.features.filter(feature => feature.geometry !== null) };
    const decorate = (features, stroke) => L.geoJSON({ ...mapped, features }, {
      interactive: false,
      style: () => ({ ...stroke }),
      onEachFeature: () => {}
    });
    const spikes = decorate(mapped.features.filter(feature => roadStyle(feature.properties).spikes), ICY_SPIKES);
    const layer = L.geoJSON(mapped, {
      style: feature => {
        const style = roadStyle(feature.properties);
        return { weight: ROAD_WEIGHT, lineCap: 'round', ...style,
          className: `snowplow-road ${style.className || ''}`.trim() };
      },
      onEachFeature: bindStreetDetails
    });
    const treated = mapped.features.filter(feature =>
      Object.hasOwn(feature.properties, 'Cindered') && cinderStatus(feature.properties) === 'Yes');
    // Round zero-length dashes form alternating large and small circular grains.
    for (const group of [spikes, ...CINDER_STROKES.map(stroke => decorate(treated, stroke))]) {
      group.getLayers().forEach(road => {
        road.snowplowDecorative = true;
        road.toGeoJSON = undefined; // Leaflet skips these, so exports keep one feature per street.
        group.removeLayer(road);
        layer.addLayer(road);
      });
    }
    return layer;
  }

  /**
   * Create an inactive Leaflet snowplow layer and its legend and warning state.
   * @pre Leaflet and the document exist. The page's status UI is ready before activation.
   * @param {object} map The Leaflet map the layer will be added to.
   * @param {Function} onUpdate Receives whether the warning changed after state is updated.
   * @param {Function} onData Optional callback receiving each validated successful feed, including unmapped streets.
   * @sideEffects Layer add/remove starts/stops feed polling and aborts obsolete requests.
   */
  function create(map, onUpdate, onData = () => {}) {
    const styles = legendItems();
    const layer = L.geoJSON(null);
    let timer = null;
    let request = null;
    let hasMappedRoads = false;
    let notice = '';
    let loadError = '';
    let unmappedStreets = [];
    let renderer = null;
    const syncFilter = () => syncOutlineFilter(map);

    /**
     * Fetch and apply one update only if this activation still owns the request.
     * @pre The layer is enabled. A second request is not started while one is pending.
     * @post Replaces roads and warnings on success; reports failure while keeping previous roads and missing street names.
     */
    async function refresh() {
      if (request) return;
      const controller = new AbortController();
      request = controller;
      const hadMappedRoads = hasMappedRoads;
      let nextNotice = '';
      let nextError = '';
      let nextUnmappedStreets = unmappedStreets;
      try {
        const response = await fetch(FEED_URL, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error(`Request failed (${response.status}).`);
        const data = validateGeoJson(await response.json());
        if (request !== controller) return;
        const features = [];
        const missingStreets = [];
        for (const feature of data.features) {
          if (feature.geometry === null) missingStreets.push(feature.properties.Street.trim());
          else features.push(feature);
        }
        const focusedStreet = layer.getLayers().find(road => road.getElement() === document.activeElement)
          ?.feature.properties.Street.trim();
        const updated = createPreview({ ...data, features });
        layer.clearLayers();
        updated.getLayers().forEach(road => {
          updated.removeLayer(road);
          layer.addLayer(road);
        });
        if (focusedStreet) {
          layer.getLayers().find(road => !road.snowplowDecorative &&
            road.feature.properties.Street.trim() === focusedStreet)?.getElement()?.focus({ preventScroll: true });
        }
        hasMappedRoads = features.length > 0;
        onData(data);
        nextUnmappedStreets = missingStreets;
        nextNotice = data.features.length ? '' : 'No streets reported.';
      } catch (err) {
        if (request !== controller) return;
        console.error('Error refreshing Snowplow Status:', err);
        const summary = hasMappedRoads
          ? 'Street status refresh failed; the map is showing stale data.'
          : 'Could not load street status.';
        nextError = `${summary} ${err?.message || String(err)}`;
      } finally {
        if (request === controller) request = null;
      }
      const warningChanged = loadError !== nextError ||
        unmappedStreets.join('\n') !== nextUnmappedStreets.join('\n');
      unmappedStreets = nextUnmappedStreets;
      if (notice !== nextNotice || warningChanged || hadMappedRoads !== hasMappedRoads) {
        notice = nextNotice;
        loadError = nextError;
        onUpdate(warningChanged);
      }
    }

    layer.on({
      add() {
        renderer = map.getRenderer(layer);
        renderer.on('update', syncFilter);
        syncFilter();
        notice = 'Loading street status\u2026';
        refresh();
        timer = setInterval(refresh, REFRESH_INTERVAL_MS);
      },
      remove() {
        renderer?.off('update', syncFilter);
        renderer = null;
        clearInterval(timer);
        timer = null;
        request?.abort();
        request = null;
        hasMappedRoads = false;
        notice = '';
        loadError = '';
        unmappedStreets = [];
        layer.clearLayers();
      }
    });
    return {
      id: 'snowplow-status',
      layer,
      activated: false,
      loadsOnAdd: true,
      icon: 'fa-solid fa-snowplow',
      color: statusStyle('plowed').color,
      stacItemUrl: 'https://storage.googleapis.com/pmc-cert-stac-catalog/pmcpoa-snowplow-map/item.json',
      legendItems: styles,
      get loadWarning() {
        const count = unmappedStreets.length;
        const geometryWarning = count
          ? `Street geometry unavailable for ${count} ${count === 1 ? 'street' : 'streets'}.`
          : '';
        return {
          summary: [loadError, geometryWarning].filter(Boolean).join(' '),
          loadError, geometryWarning, unmappedStreets
        };
      },
      get showInLegend() { return hasMappedRoads || (!loadError && !unmappedStreets.length); },
      legendNotice: () => notice
    };
  }

  window.SnowplowOverlay = { create, createPreview, streetTable, syncOutlineFilter, legendItems, legendSwatch };
})();
