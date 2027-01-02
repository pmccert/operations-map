(() => {
  const FEED_URL = 'https://us-central1-pmc-cert.cloudfunctions.net/sheet-to-streetname-geojson/1rL5mpL36_uWzgFXcMfQU1D_7SmSXSo9ndKQ7uEwBKCs?location_column=Street&sheet=Street%20Status&range=%27Street%20Status%27%21A1%3AG';
  const DEFAULT_REFRESH_INTERVAL_MS = 60000; // One minute between feed checks unless the page chooses another.
  const ROAD_WEIGHT = 4; // Default road stroke width in pixels.
  const PLOWED_WEIGHT = 5; // Plowed and unplowed roads share a medium width in pixels.
  const CLEAR_WEIGHT = 3; // Clear roads recede behind roads that still need attention.
  const UNPLOWED_WEIGHT = PLOWED_WEIGHT;
  const UNPLOWED_BACKGROUND = { color: '#ff5757', weight: 6 }; // Six-pixel solid backing for unplowed roads.
  const OUTLINE_WEIGHT = 7; // Wide enough for the SVG filter to cut out the center.
  const UNKNOWN_WEIGHT = 2; // Thin stroke for roads without a recognized status.
  const CINDER_DASH = '0 20'; // Zero-length round dashes form circular dots on a twenty-pixel repeat.
  const UNPLOWED_DASH = '16 4'; // Sixteen-pixel dashes plus four-pixel gaps match the cinder repeat.
  const UNPLOWED_DASH_OFFSET = '8'; // Shift by half a dash so zero-offset cinder dots sit at dash centers.
  const CINDER_HALO_WEIGHT = 7; // White backing extends one and a half pixels around each dot.
  const CINDER_WEIGHT = 4; // Four-pixel cinder dots.
  const CINDER_COLOR = '#5C3E3C'; // Dark brown-gray matches the cindered road treatment.
  const CINDER_STROKES = [
    { color: '#ffffff', weight: CINDER_HALO_WEIGHT, lineCap: 'round', dashArray: CINDER_DASH, dashOffset: '0' },
    { color: CINDER_COLOR, weight: CINDER_WEIGHT, lineCap: 'round', dashArray: CINDER_DASH, dashOffset: '0' }
  ];
  const ICY_COLOR = '#8bdcf0'; // Icy blue used for the road outline.
  const ICY_BORDER = '#003b8e'; // Dark blue background and border distinguish ice from hazardous roads.
  const HAZARD_COLOR = '#d55e00'; // Orange used for the hazardous road outline.
  const HAZARD_BORDER = '#8b3800'; // Dark orange border around the hazardous road outline.
  const DRIVABILITY_BORDER_EXTRA = 4; // Two pixels of dark border on each side of the colored outline.
  const WARNING_SIZE = 24; // Warning triangle width and height in pixels on the map.
  const WARNING_SPACING = 56; // Screen pixels between triangle centers, leaving room for cinder dots.
  const WARNING_SWATCH_SIZE = 16; // Small enough to leave cinder dots visible at both ends of a swatch.
  const WARNING_Z_OFFSET = -1000; // Keeps warning triangles underneath incident markers.
  const HIGHLIGHT_COLOR = '#ff2bd6'; // Magenta is unused by road statuses, detours, and selection.
  const HIGHLIGHT_WEIGHT = 18; // Pixel width of the glow, visible on both sides of the widest road.
  const HIGHLIGHT_END_RADIUS = 7; // Pixel radius of the dots marking where a segment starts and ends.
  const DRIVABILITY_STYLES = new Map([
    ['icy', { label: 'Icy', color: ICY_COLOR, borderColor: ICY_BORDER, weight: 9, warningType: 'icy' }],
    ['hazardous', { label: 'Hazardous', color: HAZARD_COLOR, borderColor: HAZARD_BORDER, weight: 9, warningType: 'hazardous' }]
  ]);
  const STYLES = new Map([
    ['clear', { label: 'Clear', color: '#009e73', weight: CLEAR_WEIGHT }],
    ['plowed', { label: 'Plowed', color: '#003b8e', weight: PLOWED_WEIGHT }],
    ['unplowed', { label: 'Unplowed', color: '#8b0000', weight: UNPLOWED_WEIGHT, background: UNPLOWED_BACKGROUND,
      className: 'snowplow-road-unplowed', dashArray: UNPLOWED_DASH, dashOffset: UNPLOWED_DASH_OFFSET, lineCap: 'butt' }],
    ['cindered', { label: 'Cindered', color: '#003b8e', dashArray: '1 8' }],
    ['not serviceable', { label: 'Not serviceable', color: '#000000', weight: OUTLINE_WEIGHT, className: 'snowplow-road-outline' }],
    ['unknown', { label: 'Unknown status', color: '#808080', weight: UNKNOWN_WEIGHT, dashArray: '12 6' }]
  ]);

  /**
   * Resolve a plow status to its catalog style, using Unknown for unrecognized values.
   * @pre `status` is a value from a feed row or nullish.
   * @post Drivability values never become plow-status styles.
   * @sideEffects None.
   */
  function statusStyle(status) {
    const key = typeof status === 'string' ? status.trim().toLowerCase().replace(/\s*\/\s*/, '/') : '';
    return STYLES.get(key === 'not servicable' ? 'not serviceable' : key) || STYLES.get('unknown');
  }

  /**
   * Resolve the sheet's drivability value, accepting both published header spellings.
   * @pre Properties belong to a validated street feature.
   * @post Returns `ok`, `icy`, `hazardous`, or null; legacy combined warning status remains Hazardous.
   * @sideEffects None.
   */
  function drivabilityType(properties) {
    const source = Object.hasOwn(properties, 'Driveability') ? properties.Driveability : properties.Drivability;
    if (typeof source === 'string') {
      const value = source.trim().toLowerCase();
      if (['ok', 'icy', 'hazardous'].includes(value)) return value;
      if (value) return null;
    }
    const oldStatus = typeof properties.Status === 'string' ? properties.Status.trim().toLowerCase().replace(/\s*\/\s*/, '/') : '';
    return oldStatus === 'icy/hazardous' ? 'hazardous' : null;
  }

  /**
   * Return the normalized drivability label used by legends and street details.
   * @pre Properties belong to a validated street feature.
   * @post Missing or unrecognized values are labeled Unknown.
   * @sideEffects None.
   */
  function drivabilityLabel(properties) {
    const type = drivabilityType(properties);
    return type === 'ok' ? 'OK' : type ? type[0].toUpperCase() + type.slice(1) : 'Unknown';
  }

  /**
   * Return the road stroke or its darker border for icy or hazardous drivability.
   * @pre Properties belong to a validated street feature.
   * @post OK and unknown drivability do not add a road outline.
   * @sideEffects None.
   */
  function drivabilityOutline(properties, border = false) {
    const type = drivabilityType(properties);
    const style = DRIVABILITY_STYLES.get(type);
    return style ? { color: border ? style.borderColor : style.color,
      weight: style.weight + (border ? DRIVABILITY_BORDER_EXTRA : 0), lineCap: 'round',
      className: border ? 'snowplow-road' : 'snowplow-road snowplow-drivability-inner' } : null;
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
   * Resolve plow status separately from drivability and treatment; legacy Cindered is used only without its own column.
   * @post Unrecognized conditions remain Unknown even if treatment is YES.
   * @sideEffects None.
   */
  function roadStyle(properties) {
    const style = statusStyle(properties.Status);
    return Object.hasOwn(properties, 'Cindered') && style === STYLES.get('cindered')
      ? STYLES.get('unknown') : style;
  }

  /**
   * Return the complete Leaflet stroke style for a street, clearing obsolete dash patterns.
   * @pre Properties belong to a validated street feature.
   */
  function roadStroke(properties) {
    const style = roadStyle(properties);
    return { weight: ROAD_WEIGHT, lineCap: 'round', ...style, dashArray: style.dashArray || null,
      dashOffset: style.dashOffset || null,
      className: `snowplow-road ${style.className || ''}`.trim() };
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
      ['Drivability', drivabilityLabel(properties)],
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
   * Build tooltip text from a validated street, its plow status, drivability, and cindering status.
   * @pre Properties belong to a validated street feature.
   * @post Returns a detached text-only element; unknown road and cindering statuses remain explicit.
   */
  function streetTooltip(properties) {
    const tooltip = document.createElement('span');
    tooltip.textContent = `${properties.Street.trim()} - ${roadStyle(properties).label} - ` +
      `Drivability: ${drivabilityLabel(properties)} - Cindered: ${cinderStatus(properties)}`;
    return tooltip;
  }

  /**
   * Build a semantic, non-spatial alternative containing every reported street, including unmapped ones.
   * @pre The document exists; data is a decoded street FeatureCollection.
   * @post Returns a detached table with scoped headers and decorative icons for Clear, Plowed,
   * OK, Icy, Hazardous, and Yes cindering.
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
    for (const label of ['Street', 'Status', 'Drivability', 'Cindered', 'Date plowed', 'Date cindered',
      'Time updated', 'Map geometry']) {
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
        const iconClass = (label === 'Cindered' && value === 'Yes') || (label === 'Status' && value === 'Clear') ||
          (label === 'Drivability' && value === 'OK') ? 'fa-check'
          : label === 'Status' && value === 'Plowed' ? 'fa-snowplow'
            : label === 'Drivability' && value === 'Icy' ? 'fa-snowflake'
              : label === 'Drivability' && value === 'Hazardous' ? 'fa-triangle-exclamation' : '';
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
   * Update the accessible name of an attached road from its current properties.
   * @pre Feature and road describe the same validated street.
   * @sideEffects Updates the SVG path when present.
   */
  function updateStreetName(feature, road) {
    const path = road.getElement();
    if (!path) return;
    path.setAttribute('aria-label', [feature.properties.Street.trim(), ...streetFields(feature.properties)
      .filter(([, value]) => typeof value === 'string' && value.trim())
      .map(([label, value]) => `${label}: ${value.trim()}`)].join('. '));
  }

  /**
   * Mark the extent of a road segment with a glow under the road and a dot at each end.
   * @pre The map has a view; latlngs is a Leaflet line or multi-line with at least two points per part.
   * @post Points shared by two parts are joins, not ends, so they get no dot.
   * @returns {Function} Removes the highlight; safe to call more than once.
   */
  function highlightSegment(map, latlngs) {
    const lines = Array.isArray(latlngs[0]) && typeof latlngs[0][0] !== 'number' ? latlngs : [latlngs];
    const halo = L.polyline(lines, { color: HIGHLIGHT_COLOR, weight: HIGHLIGHT_WEIGHT,
      opacity: 0.75, interactive: false }).addTo(map);
    halo.bringToBack();
    const ends = new Map();
    for (const point of lines.flatMap(line => [line[0], line[line.length - 1]])) {
      const key = String(point);
      ends.set(key, ends.has(key) ? null : point);
    }
    const marks = [halo, ...[...ends.values()].filter(Boolean).map(point => L.circleMarker(point,
      { radius: HIGHLIGHT_END_RADIUS, color: '#000000', weight: 3, fillColor: HIGHLIGHT_COLOR,
        fillOpacity: 1, interactive: false }).addTo(map))];
    return () => marks.forEach(mark => mark.remove());
  }

  /**
   * Bind a text popup and keyboard-operable SVG road without intercepting map navigation keys.
   * @pre The road is a Leaflet path for a validated feature.
   * @post Hover and keyboard focus show the street name, road status, and cindering; Enter/Space open details and Escape dismisses them.
   * Focus has a full textual street description.
   * @sideEffects Registers layer events and assigns SVG accessibility attributes and tooltip content.
   * A document Escape listener exists only while the tooltip is open.
   */
  function bindStreetDetails(feature, road) {
    road.bindPopup(streetPopup(feature.properties));
    road.bindTooltip(streetTooltip(feature.properties), { sticky: true, className: 'snowplow-street-label' });
    const dismissTooltip = event => {
      if (event.key === 'Escape') road.closeTooltip();
    };
    let tooltipMap;
    /**
     * Keep an open tooltip narrow enough for Leaflet's automatic left/right placement.
     * @pre The tooltip is open and tooltipMap is the road's map.
     * @sideEffects Updates tooltip sizing and position after a map resize.
     */
    const resizeTooltip = () => {
      const tooltip = road.getTooltip();
      const spacing = 20; // Pixels reserved for the tooltip arrow, borders, and map edge.
      tooltip.getElement().style.maxWidth = `${Math.max(0, tooltipMap.getSize().x / 2 - spacing)}px`;
      tooltip.update();
    };
    road.on('tooltipopen', () => {
      tooltipMap = road._map;
      resizeTooltip();
      tooltipMap.on('resize', resizeTooltip);
      document.addEventListener('keydown', dismissTooltip);
    });
    road.on('tooltipclose', () => {
      tooltipMap.off('resize', resizeTooltip);
      document.removeEventListener('keydown', dismissTooltip);
    });
    let clearHighlight = () => {};
    const unhighlight = () => clearHighlight();
    const highlight = () => {
      clearHighlight();
      clearHighlight = highlightSegment(road._map, road.getLatLngs());
    };
    road.on('mouseover', highlight);
    road.on('mouseout', unhighlight);
    road.on('remove', unhighlight);
    road.on('add', () => {
      const path = road.getElement();
      path.setAttribute('tabindex', '0');
      path.setAttribute('role', 'button');
      updateStreetName(feature, road);
      path.onfocus = highlight;
      path.onblur = unhighlight;
      path.onkeydown = event => {
        if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') {
          road.closeTooltip();
          road.closePopup();
        }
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
          <filter id="snowplow-legend-outline-filter" filterUnits="userSpaceOnUse" x="0" y="0" width="44" height="18">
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
    const background = style.background ? `
      <line x1="4" y1="9" x2="40" y2="9" stroke="${style.background.color}"
        stroke-width="${style.background.weight}" stroke-linecap="round" />` : '';
    const border = style.borderColor ? `
      <line x1="4" y1="9" x2="40" y2="9" stroke="${style.borderColor}"
        stroke-width="${style.weight + DRIVABILITY_BORDER_EXTRA}" stroke-linecap="round" />` : '';
    const treatment = style.cinderOverlay ? CINDER_STROKES.map(stroke => `
      <line x1="4" y1="9" x2="40" y2="9" stroke="${stroke.color}" stroke-width="${stroke.weight}"
        stroke-linecap="${stroke.lineCap}" stroke-dasharray="${stroke.dashArray}"
        stroke-dashoffset="${stroke.dashOffset}" />`).join('') : '';
    const warning = style.warningType ? `
      <svg x="14" y="1" width="${WARNING_SWATCH_SIZE}" height="${WARNING_SWATCH_SIZE}" viewBox="0 0 24 24">${warningShape(style.warningType)}
      </svg>` : '';
    return `<svg class="legend-line-swatch" width="44" height="18" aria-hidden="true" focusable="false">
      ${background}${border}
      <line x1="4" y1="9" x2="40" y2="9" stroke="${style.color}"
        stroke-width="${style.weight ?? ROAD_WEIGHT}" stroke-linecap="${style.lineCap || 'round'}"
        stroke-dasharray="${style.dashArray || 'none'}"
        stroke-dashoffset="${style.dashOffset || '0'}"
        class="${style.className || ''}" />
      ${treatment}${warning}
    </svg>`;
  }

  /**
   * Return fresh copies of the built-in legend styles and prepare their SVG filters.
   * @pre The document body exists; Leaflet is not required.
   */
  function legendItems() {
    installOutlineFilters();
    // Status-only Cindered records and the separate Cindered column draw differently, so list both.
    const statusStyles = Array.from(STYLES).flatMap(([key, style]) => key !== 'cindered' ? [{ ...style, lineSwatch: true }] : [
      { ...style, label: 'Cindered (status only)', lineSwatch: true, statusOnly: true },
      { label: 'Cindered (dots over any status)', color: style.color, lineSwatch: true, cinderOverlay: true }
    ]);
    return [...statusStyles, ...Array.from(DRIVABILITY_STYLES.values(), style => ({ ...style, lineSwatch: true }))];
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
   * Space warning positions evenly along a road in screen pixels at the map's current zoom.
   * @pre The map has a view; geometry is a validated LineString or MultiLineString.
   * @post Returns at least one position, falling back to the middle of the longest part of a short road.
   * @sideEffects None.
   */
  function warningPositions(map, { type, coordinates }) {
    const parts = (type === 'LineString' ? [coordinates] : coordinates).map(part => {
      const points = part.map(([longitude, latitude]) => map.project([latitude, longitude]));
      const lengths = points.slice(1).map((point, i) => Math.hypot(point.x - points[i].x, point.y - points[i].y));
      return { points, lengths, total: lengths.reduce((sum, length) => sum + length, 0) };
    });
    const along = ({ points, lengths }, distance) => {
      let i = 0;
      while (i < lengths.length - 1 && distance > lengths[i]) distance -= lengths[i++];
      const ratio = lengths[i] ? distance / lengths[i] : 0;
      const [start, end] = [points[i], points[i + 1]];
      return map.unproject([start.x + (end.x - start.x) * ratio, start.y + (end.y - start.y) * ratio]);
    };
    const positions = parts.flatMap(part => {
      const count = Math.round(part.total / WARNING_SPACING);
      // The half-step offset centers the triangles, leaving equal room at both ends.
      return Array.from({ length: count }, (_, i) => along(part, (i + 0.5) * part.total / count));
    });
    if (positions.length) return positions;
    const longest = parts.reduce((best, part) => part.total > best.total ? part : best);
    return [along(longest, longest.total / 2)];
  }

  /**
   * Build a group of noninteractive warning triangles that respaces itself after each zoom.
   * @pre Leaflet exists; features have validated line geometry.
   * @post Markers exist only while the group has been added to a map; roads underneath stay clickable.
   * @sideEffects Subscribes to the map's zoomend event while added.
   */
  function warningTrail(features, type) {
    const trail = L.featureGroup();
    const icon = L.divIcon({
      className: 'snowplow-warning',
      iconSize: [WARNING_SIZE, WARNING_SIZE],
      html: `<svg width="${WARNING_SIZE}" height="${WARNING_SIZE}" viewBox="0 0 24 24"
        aria-hidden="true" focusable="false">${warningShape(type)}</svg>`
    });
    let map = null;
    const redraw = () => {
      trail.clearLayers();
      for (const position of features.flatMap(feature => warningPositions(map, feature.geometry))) {
        trail.addLayer(L.marker(position, { icon, interactive: false, keyboard: false, zIndexOffset: WARNING_Z_OFFSET }));
      }
    };
    trail.on('add', event => {
      if (event.propagatedFrom) return; // Feature groups also relay each child marker's add event.
      map = trail._map;
      map.on('zoomend', redraw);
      redraw();
    });
    trail.on('remove', event => {
      if (!event.propagatedFrom) map.off('zoomend', redraw);
    });
    return trail;
  }

  /**
   * Return the fixed SVG warning icon for one normalized drivability value.
   * @pre `type` is `icy` or `hazardous`.
   * @post Returns static SVG markup with no feed-provided content.
   * @throws {Error} If `type` is not a supported warning type.
   */
  function warningShape(type) {
    if (type === 'icy') {
      return `<path d="M12 3 22 21H2Z" fill="${ICY_BORDER}" stroke="${ICY_BORDER}" stroke-width="2" stroke-linejoin="round" />
        <text x="12" y="18" fill="#ffffff" font-size="12" font-weight="700" text-anchor="middle">❄</text>`;
    }
    if (type === 'hazardous') {
      return `<path d="M12 3 22 21H2Z" fill="#facc15" stroke="#000000" stroke-width="2" stroke-linejoin="round" />
        <path d="M12 9v6M12 18v.1" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" />`;
    }
    throw new Error(`Invalid snowplow warning type: ${type}`);
  }

  /**
   * Build noninteractive outline paths for features with icy or hazardous drivability.
   * @pre Features have validated line geometry.
   * @post Returns detached inner paths followed by darker border paths, excluded from GeoJSON export.
   */
  function drivabilityOutlineLayers(features) {
    const outlined = features.filter(feature => drivabilityOutline(feature.properties));
    if (!outlined.length) return [];
    const paths = [];
    for (const border of [false, true]) {
      const group = L.geoJSON({ type: 'FeatureCollection', features: outlined }, {
        interactive: false,
        style: feature => drivabilityOutline(feature.properties, border),
        onEachFeature: () => {}
      });
      for (const path of group.getLayers()) {
        group.removeLayer(path);
        path.snowplowDrivabilityOutline = true;
        path.snowplowDrivabilityBorder = border;
        path.snowplowDecorative = true;
        path.toGeoJSON = undefined;
        path.on('add', () => path.bringToBack());
        paths.push(path);
      }
    }
    return paths;
  }

  /**
   * Build validated roads with cindering dots above the status strokes and warning triangles on icy roads.
   * @pre Leaflet and the document body exist; data is a decoded FeatureCollection.
   * @post Returns a detached layer; decorations are noninteractive and omitted from GeoJSON export.
   * @invariant Triangles paint above the dots, so cindered icy roads show dots between triangles.
   * @throws {Error} If the input violates the street GeoJSON contract.
   */
  function createPreview(data) {
    installOutlineFilters();
    const validated = validateGeoJson(data);
    const mapped = { ...validated, features: validated.features.filter(feature => feature.geometry !== null) };
    const decorate = (features, stroke) => L.geoJSON({ ...mapped, features }, {
      interactive: false,
      style: feature => typeof stroke === 'function' ? stroke(feature) : ({ ...stroke }),
      onEachFeature: () => {}
    });
    const layer = L.geoJSON(mapped, {
      style: feature => roadStroke(feature.properties),
      onEachFeature: bindStreetDetails
    });
    const treated = mapped.features.filter(feature =>
      Object.hasOwn(feature.properties, 'Cindered') && cinderStatus(feature.properties) === 'Yes');
    const addDecoration = item => {
      item.snowplowDecorative = true;
      item.toGeoJSON = undefined; // Leaflet skips these, so exports keep one feature per street.
      layer.addLayer(item);
    };
    for (const feature of mapped.features) {
      if (!roadStyle(feature.properties).background) continue;
      const group = decorate([feature], { ...UNPLOWED_BACKGROUND, opacity: 1, lineCap: 'round', className: 'snowplow-road' });
      for (const path of group.getLayers()) {
        group.removeLayer(path);
        path.snowplowBackground = true;
        path.on('add', () => path.bringToBack());
        addDecoration(path);
      }
    }
    for (const outline of drivabilityOutlineLayers(mapped.features)) addDecoration(outline);
    // Round zero-length dashes form alternating large and small circular grains.
    for (const group of CINDER_STROKES.map(stroke => decorate(treated, stroke))) {
      group.getLayers().forEach(road => {
        group.removeLayer(road);
        addDecoration(road);
      });
    }
    for (const type of ['icy', 'hazardous']) {
      const warnings = mapped.features.filter(feature => drivabilityType(feature.properties) === type);
      if (warnings.length) addDecoration(warningTrail(warnings, type));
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
    let refreshIntervalMs = DEFAULT_REFRESH_INTERVAL_MS;
    let request = null;
    let hasMappedRoads = false;
    let notice = '';
    let loadError = '';
    let unmappedStreets = [];
    let renderer = null;
    let roads = [];
    let warningLayers = new Map();
    const syncFilter = () => syncOutlineFilter(map);

    /**
     * Reconcile reported streets without replacing geometry for existing street occurrences.
     * @pre Features are validated, mapped streets. Duplicate names are matched in feed order.
     * @post Existing road paths retain their original geometry and focus; new and removed streets
     * are added and removed. Status, tooltip, popup, accessible name, treatment dots, and warnings stay current.
     * @sideEffects Mutates Leaflet layers and DOM paths; geometry changes require reactivation.
     */
    function updateRoads(features) {
      const previous = new Map();
      for (const record of roads) {
        const key = record.feature.properties.Street.trim();
        if (!previous.has(key)) previous.set(key, []);
        previous.get(key).push(record);
      }
      const next = [];
      const added = [];
      let restackDecorations = false;
      for (const feature of features) {
        const key = feature.properties.Street.trim();
        const record = previous.get(key)?.shift();
        if (!record) {
          added.push(feature);
          continue;
        }
        const oldProperties = record.feature.properties;
        const oldStyle = roadStyle(oldProperties);
        const oldCindered = cinderStatus(oldProperties);
        const oldDrivability = drivabilityType(oldProperties);
        record.feature.properties = feature.properties;
        if (roadStyle(feature.properties) !== oldStyle) {
          record.road.setStyle(roadStroke(feature.properties));
          record.road.getElement()?.classList.toggle('snowplow-road-outline',
            roadStyle(feature.properties).className === 'snowplow-road-outline');
          record.road.getElement()?.classList.toggle('snowplow-road-unplowed',
            Boolean(roadStyle(feature.properties).background));
          if (record.background) layer.removeLayer(record.background);
          record.background = null;
          if (roadStyle(feature.properties).background) {
            const preview = createPreview({ type: 'FeatureCollection', features: [record.feature] });
            record.background = preview.getLayers().find(item => item.snowplowBackground);
            preview.removeLayer(record.background);
            layer.addLayer(record.background);
            for (const outline of record.drivabilityOutlines) outline.bringToBack();
          }
        }
        if (JSON.stringify(oldProperties) !== JSON.stringify(feature.properties)) {
          record.road.setPopupContent(streetPopup(feature.properties));
          record.road.setTooltipContent(streetTooltip(feature.properties));
          updateStreetName(record.feature, record.road);
        }
        if (oldDrivability !== drivabilityType(feature.properties)) {
          for (const outline of record.drivabilityOutlines) layer.removeLayer(outline);
          record.drivabilityOutlines = drivabilityOutlineLayers([record.feature]);
          for (const outline of record.drivabilityOutlines) layer.addLayer(outline);
        }
        if (oldCindered !== cinderStatus(feature.properties) ||
            Object.hasOwn(oldProperties, 'Cindered') !== Object.hasOwn(feature.properties, 'Cindered')) {
          restackDecorations = true;
          for (const decoration of record.decorations) layer.removeLayer(decoration);
          record.decorations = [];
          if (Object.hasOwn(feature.properties, 'Cindered') && cinderStatus(feature.properties) === 'Yes') {
            for (const stroke of CINDER_STROKES) {
              const decoration = L.geoJSON({ type: 'FeatureCollection', features: [record.feature] },
                { interactive: false, style: () => ({ ...stroke }), onEachFeature: () => {} });
              for (const path of decoration.getLayers()) {
                decoration.removeLayer(path);
                path.snowplowDecorative = true;
                path.toGeoJSON = undefined;
                layer.addLayer(path);
                record.decorations.push(path);
              }
            }
          }
        }
        next.push(record);
      }
      for (const records of previous.values()) {
        for (const record of records) {
          layer.removeLayer(record.road);
          if (record.background) layer.removeLayer(record.background);
          for (const outline of record.drivabilityOutlines) layer.removeLayer(outline);
          for (const decoration of record.decorations) layer.removeLayer(decoration);
        }
      }
      if (added.length) {
        restackDecorations = true;
        const preview = createPreview({ type: 'FeatureCollection', features: added });
        const records = new Map(added.map(feature => [feature, {
          feature, road: null, background: null, drivabilityOutlines: [], decorations: []
        }]));
        for (const item of preview.getLayers()) {
          if (!item.feature) continue;
          const record = records.get(item.feature);
          if (item.snowplowBackground) record.background = item;
          else if (item.snowplowDrivabilityOutline) record.drivabilityOutlines.push(item);
          else if (item.snowplowDecorative) record.decorations.push(item);
          else record.road = item;
          preview.removeLayer(item);
          layer.addLayer(item);
        }
        next.push(...records.values());
      }
      if (restackDecorations) {
        for (const index of CINDER_STROKES.keys()) {
          for (const record of next) record.decorations[index]?.bringToFront();
        }
      }
      const warningGroups = ['icy', 'hazardous'].map(type => ({
        type,
        records: next.filter(record => drivabilityType(record.feature.properties) === type)
      }));
      const warningsChanged = warningGroups.some(({ type, records }) => {
        const previous = warningLayers.get(type)?.roads || [];
        return previous.length !== records.length || previous.some((road, index) => road !== records[index].road);
      });
      if (warningsChanged) {
        for (const { layer: oldLayer } of warningLayers.values()) layer.removeLayer(oldLayer);
        warningLayers = new Map();
        for (const { type, records } of warningGroups) {
          if (!records.length) continue;
          const warning = warningTrail(records.map(record => record.feature), type);
          warning.snowplowDecorative = true;
          warning.toGeoJSON = undefined;
          layer.addLayer(warning);
          warningLayers.set(type, { layer: warning, roads: records.map(record => record.road) });
        }
      }
      roads = next;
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
        updateRoads(features);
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

    /** Replace any running feed timer; an interval of 0 leaves polling off. */
    function schedulePolling() {
      clearInterval(timer);
      timer = refreshIntervalMs > 0 ? setInterval(refresh, refreshIntervalMs) : null;
    }

    /**
     * Change how often the enabled layer checks the feed.
     * @pre ms is a finite, non-negative number of milliseconds; 0 turns polling off.
     * @post An enabled layer polls at the new interval, and fetches at once if polling was off.
     * Enabling the layer still loads the feed once while polling is off.
     * @sideEffects May replace the polling timer and start a feed request.
     * @throws {Error} If ms is not a finite, non-negative number.
     */
    function setRefreshInterval(ms) {
      if (!Number.isFinite(ms) || ms < 0) throw new Error(`Invalid snowplow refresh interval: ${ms}`);
      if (ms === refreshIntervalMs) return;
      const wasOff = refreshIntervalMs === 0;
      refreshIntervalMs = ms;
      if (!renderer) return;
      schedulePolling();
      if (wasOff) refresh();
    }

    layer.on({
      add() {
        renderer = map.getRenderer(layer);
        renderer.on('update', syncFilter);
        syncFilter();
        notice = 'Loading street status\u2026';
        refresh();
        schedulePolling();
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
        roads = [];
        warningLayers = new Map();
      }
    });
    return {
      id: 'snowplow-status',
      layer,
      setRefreshInterval,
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

  window.SnowplowOverlay = { feedUrl: FEED_URL, create, createPreview, streetTable, syncOutlineFilter, legendItems, legendSwatch,
    highlightSegment, warningShape };
})();
