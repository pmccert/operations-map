(() => {
  const status = document.getElementById('prototype-status');
  const overlay = window.SnowplowOverlay;
  if (!window.L || !overlay) {
    status.textContent = 'Could not start the prototype. Reload to retry.';
    console.error('The prototype requires Leaflet and SnowplowOverlay.');
    return;
  }
  const key = document.getElementById('combination-key');
  // Unknown is a data-failure fallback, not a sheet option, so it stays out of the combination grid.
  const legend = overlay.legendItems();
  const statuses = legend.filter(item => !item.cinderOverlay && !item.statusOnly &&
    item.label !== 'Unknown status' && !item.warningType);
  for (const style of statuses) {
    for (const treated of [false, true]) {
      const item = document.createElement('li');
      item.innerHTML = overlay.legendSwatch({ ...style, cinderOverlay: treated });
      item.append(`${style.label}, ${treated ? 'cindered' : 'uncindered'}`);
      key.append(item);
    }
  }
  for (const style of legend.filter(item => item.warningType)) {
    for (const treated of [false, true]) {
      const item = document.createElement('li');
      item.innerHTML = overlay.legendSwatch({ ...style, cinderOverlay: treated });
      item.append(`${style.label} drivability, ${treated ? 'cindered' : 'uncindered'}`);
      key.append(item);
    }
  }
  const unknown = legend.find(item => item.label === 'Unknown status');
  const unknownItem = document.createElement('li');
  unknownItem.innerHTML = overlay.legendSwatch(unknown);
  unknownItem.append('Unknown status (blank or unrecognized)');
  key.append(unknownItem);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const map = L.map('snowplow-map', {
    zoomAnimation: !reducedMotion, fadeAnimation: !reducedMotion, markerZoomAnimation: !reducedMotion
  }).setView([34.857, -119.155], 13); // Town overview before sample geometry loads.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> | Geometry: PMCPOA',
    maxNativeZoom: 19, // Highest native tile zoom.
    maxZoom: 20 // Preserve over-zoom for close road inspection.
  }).addTo(map);

  /**
   * Load real catalog geometry and attach seven explicitly dated sample rows.
   * @post Displays all seven streets with sample plow status, drivability, and cindering values; unmatched
   * streets have null geometry, and catalog status values are never presented as current.
   * @sideEffects Fetches a geometry FeatureCollection, renders matched roads, fits their bounds,
   * and updates the table and visible status.
   * @throws {Error} If the geometry request fails or its response is not a FeatureCollection; the
   * failure is logged and shown in the prototype status. Missing street geometry is reported.
   */
  async function loadSamples() {
    const samples = new Map([
      ['Acacia Way Lower', ['Plowed', 'Unknown', 'YES', '09:57AM']],
      ['Adobe Lane', ['Clear', 'OK', 'NO', '']],
      ['Cedarwood Drive', ['Clear', 'OK', 'YES', '08:51AM']],
      // These made-up values demonstrate the separate icy and hazardous drivability styles.
      ['Freeman Drive Upper', ['Plowed', 'Icy', 'YES', '09:57AM']],
      ['Ivory Lane', ['Unplowed', 'Unknown', 'NO', '']],
      ['Bark Way', ['Unplowed', 'Hazardous', 'NO', '']],
      ['Acacia Way Upper', ['Plowed', 'Hazardous', 'YES', '']]
    ]);
    try {
      const response = await fetch('https://storage.googleapis.com/pmc-cert-stac-catalog/pmcpoa-snowplow-map/snowplow-map.geojson');
      if (!response.ok) throw new Error(`Geometry request failed (${response.status}).`);
      const data = await response.json();
      if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
        throw new Error('Expected a geometry FeatureCollection.');
      }
      const catalogFeatures = new Map(data.features
        .filter(feature => typeof feature.properties?.Street === 'string')
        .map(feature => [feature.properties.Street.trim(), feature]));
      const features = [...samples].map(([name, [Status, Driveability, Cindered, Time]]) => ({
        type: 'Feature',
        geometry: catalogFeatures.get(name)?.geometry ?? null,
        properties: {
          Street: name, Status, Driveability, Cindered, Time,
          'Date Cindered': Cindered === 'YES' ? '12/29/2026' : '',
          'Date Plowed': ''
        }
      }));
      const sampleData = { type: 'FeatureCollection', features };
      document.getElementById('snowplow-streets').replaceChildren(overlay.streetTable(sampleData));
      const layer = overlay.createPreview(sampleData).addTo(map);
      map.getRenderer(layer).on('update', () => overlay.syncOutlineFilter(map));
      overlay.syncOutlineFilter(map);

      const bounds = layer.getBounds();
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], animate: false }); // Pixels around sample roads.
      const mapped = new Set(features.filter(feature => feature.geometry !== null).map(feature => feature.properties.Street));
      const missing = [...samples.keys()].filter(name => !mapped.has(name));
      status.textContent = missing.length
        ? `Sample geometry unavailable: ${missing.join(', ')}.`
        : 'Seven sample streets loaded. Select a road for separate status and cindering fields. This prototype does not refresh.';
    } catch (error) {
      console.error('Snowplow prototype failed:', error);
      status.textContent = `Could not load the prototype. ${error.message} Reload to retry.`;
      document.getElementById('snowplow-streets').textContent = 'Sample street details unavailable. Use the source spreadsheet or reload to retry.';
    }
  }
  loadSamples();
})();
