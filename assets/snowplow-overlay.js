(() => {
  const FEED_URL = 'https://us-central1-pmc-cert.cloudfunctions.net/sheet-to-streetname-geojson/2PACX-1vT719vFArFwlhRhWKZUgg65gXv_IfY7_UPdL2lJvsNuM6oV-UgixathW-U5pFnaoMXjyKr1aCggR2As?location_column=Street';
  const REFRESH_INTERVAL_MS = 60000; // One minute between feed checks.
  const ROAD_WEIGHT = 4; // Default road stroke width in pixels.
  const UNPLOWED_WEIGHT = 6; // Wider stroke distinguishes unplowed roads without color.
  const OUTLINE_WEIGHT = 7; // Wide enough for the SVG filter to cut out the center.
  const UNKNOWN_WEIGHT = 2; // Thin stroke for roads without a recognized status.
  const STYLES = new Map([
    ['clear', { label: 'Clear', color: '#009e73' }],
    ['plowed', { label: 'Plowed', color: '#0050c8' }],
    ['unplowed', { label: 'Unplowed', color: '#c04000', weight: UNPLOWED_WEIGHT }],
    ['cindered', { label: 'Cindered', color: '#0050c8', dashArray: '1 8' }],
    ['not serviceable', { label: 'Not serviceable', color: '#000000', weight: OUTLINE_WEIGHT, className: 'snowplow-road-outline' }],
    ['unknown', { label: 'Unknown status', color: '#808080', weight: UNKNOWN_WEIGHT, dashArray: '12 6' }]
  ]);

  /**
   * Resolve any feed status to its catalog style, using Unknown for unrecognized values.
   * @sideEffects None.
   */
  function statusStyle(status) {
    const key = typeof status === 'string' ? status.trim().toLowerCase() : '';
    return STYLES.get(key) || STYLES.get('unknown');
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
   * Build a detached popup from validated street properties using text nodes for all feed values.
   * @returns {HTMLElement} The popup content; missing or blank optional values are omitted.
   */
  function streetPopup(properties) {
    const { Street, Status, Plowed, Time } = properties;
    const popup = document.createElement('div');
    popup.className = 'incident-popup';
    const title = document.createElement('strong');
    title.textContent = Street.trim();
    popup.append(title);
    for (const [label, value] of [
      ['Status', statusStyle(Status).label],
      ['Date plowed', properties['Date plowed'] ?? Plowed],
      ['Date cindered', properties['Date Cindered']],
      ['Time updated', properties['Time updated'] ?? Time]
    ]) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const heading = document.createElement('strong');
      heading.textContent = `${label}:`;
      popup.append(document.createElement('br'), heading, ` ${value.trim()}`);
    }
    return popup;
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
          <filter id="snowplow-legend-outline-filter" filterUnits="userSpaceOnUse" x="0" y="0" width="28" height="12">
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
    return `<svg class="legend-line-swatch" width="28" height="12" aria-hidden="true" focusable="false">
      <line x1="4" y1="6" x2="24" y2="6" stroke="${style.color}"
        stroke-width="${style.weight ?? ROAD_WEIGHT}" stroke-linecap="round"
        stroke-dasharray="${style.dashArray || 'none'}" class="${style.className || ''}" />
    </svg>`;
  }

  /**
   * Return fresh copies of the built-in legend styles and prepare their SVG filters.
   * @pre The document body exists; Leaflet is not required.
   */
  function legendItems() {
    installOutlineFilters();
    return Array.from(STYLES.values(), style => ({ ...style, lineSwatch: true }));
  }

  /**
   * Create an inactive Leaflet snowplow layer and its legend and warning state.
   * @pre Leaflet, the map, and the document body exist. The page's status UI is ready before activation.
   * @param {object} map The Leaflet map the layer will be added to.
   * @param {Function} onUpdate Receives whether the warning changed after state is updated.
   * @sideEffects Installs SVG filters. Layer add/remove starts/stops feed polling and aborts obsolete requests.
   */
  function create(map, onUpdate) {
    const styles = legendItems();
    const options = {
      style: feature => ({
        weight: ROAD_WEIGHT,
        lineCap: 'round',
        ...statusStyle(feature.properties.Status)
      }),
      onEachFeature: (feature, featureLayer) => featureLayer.bindPopup(streetPopup(feature.properties))
    };
    const layer = L.geoJSON(null, options);
    let timer = null;
    let request = null;
    let hasMappedRoads = false;
    let notice = '';
    let loadError = '';
    let unmappedStreets = [];
    let renderer = null;

    /**
     * Sync the road outline filter with Leaflet's SVG viewBox as the map pans or zooms.
     * @post No change if the renderer SVG has not been created yet.
     */
    function syncOutlineFilter() {
      const viewBox = map.getPane('overlayPane').querySelector('svg')?.viewBox.baseVal;
      const filter = document.getElementById('snowplow-road-outline-filter');
      if (!viewBox || !filter) return;
      ['x', 'y', 'width', 'height'].forEach(name => filter.setAttribute(name, String(viewBox[name])));
    }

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
        const updated = L.geoJSON({ ...data, features }, options);
        layer.clearLayers();
        updated.getLayers().forEach(road => {
          updated.removeLayer(road);
          layer.addLayer(road);
        });
        hasMappedRoads = features.length > 0;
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
      const warningChanged = loadError !== nextError || unmappedStreets.length !== nextUnmappedStreets.length;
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
        renderer.on('update', syncOutlineFilter);
        syncOutlineFilter();
        notice = 'Loading street status\u2026';
        refresh();
        timer = setInterval(refresh, REFRESH_INTERVAL_MS);
      },
      remove() {
        renderer?.off('update', syncOutlineFilter);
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
        return { summary: [loadError, geometryWarning].filter(Boolean).join(' '), unmappedStreets };
      },
      get showInLegend() { return hasMappedRoads || (!loadError && !unmappedStreets.length); },
      legendNotice: () => notice
    };
  }

  window.SnowplowOverlay = { create, legendItems, legendSwatch };
})();
