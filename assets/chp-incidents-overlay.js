(() => {
  const STAC_ITEM_URL = 'https://storage.googleapis.com/pmc-cert-stac-catalog/chp-traffic-incidents-bakersfield-region/item.json';
  const ASSET_URL = new URL('incidents.geojson', STAC_ITEM_URL).href;
  const REFRESH_INTERVAL_MS = 300000; // Five minutes between CHP snapshot checks.
  const ICON_URL = '../../assets/chp-incident-pin.svg';

  /**
   * Escape untrusted text before inserting it into a popup.
   * @param {*} value The value to convert to text.
   * @returns {string} Escaped HTML text; non-strings become an empty string.
   * @pre None.
   * @post No markup from value is emitted.
   * @sideEffects None.
   */
  function escapeHtml(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/[&<>"']/g, character => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[character]);
  }

  /**
   * Validate a CHP Point FeatureCollection before replacing the displayed snapshot.
   * @param {*} data Decoded response body.
   * @returns {object} The validated FeatureCollection.
   * @pre None.
   * @throws {Error} If the collection or any point geometry is invalid.
   * @post No returned collection contains invalid point coordinates.
   * @sideEffects None.
   */
  function validateGeoJson(data) {
    if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
      throw new Error('Expected a CHP incident GeoJSON FeatureCollection.');
    }
    data.features.forEach((feature, index) => {
      const position = feature?.geometry?.coordinates;
      if (feature?.type !== 'Feature' || feature.geometry?.type !== 'Point' ||
          !Array.isArray(position) || position.length !== 2 ||
          !position.every(Number.isFinite) || Math.abs(position[0]) > 180 ||
          Math.abs(position[1]) > 90) {
        throw new Error(`Invalid point geometry in CHP incident ${index + 1}.`);
      }
    });
    return data;
  }

  /**
   * Format a CHP incident popup from untrusted GeoJSON properties.
   * @param {*} properties GeoJSON properties.
   * @param {string[]|null} producerNames STAC producer names, or null when metadata failed.
   * @returns {string} Safe popup markup.
   * @pre None.
   * @post The returned markup contains only escaped incident and attribution text.
   * @sideEffects None.
   */
  function formatPopup(properties, producerNames) {
    const text = value => typeof value === 'string' ? value.trim() : '';
    const category = text(properties?.category);
    const location = [text(properties?.location), text(properties?.location_description)]
      .filter(Boolean).join(' - ');
    const fields = [
      ['Incident', text(properties?.incident_number)],
      ['Category', category === 'full_closure' ? 'Full closure' : category],
      ['Location', location]
    ].filter(([, value]) => value)
      .map(([label, value]) => `<br>${label}: ${escapeHtml(value)}`)
      .join('');
    const updates = [
      ['Incident updates', properties?.updates],
      ['Unit updates', properties?.unit_updates]
    ].map(([label, rows]) => {
      if (!Array.isArray(rows)) return '';
      const entries = rows.map(row => {
        const message = text(row?.text);
        const time = text(row?.time);
        return message ? `<li>${escapeHtml(time ? `${time}: ${message}` : message)}</li>` : '';
      }).join('');
      return entries ? `<details><summary>${label}</summary><ul>${entries}</ul></details>` : '';
    }).join('');
    const aliases = {
      'California Highway Patrol': 'CHP',
      'Pine Mountain Club Property Owners Association': 'PMCPOA'
    };
    const attribution = producerNames === null ? '<div>Source attribution unavailable.</div>' :
      producerNames.length
        ? `<div>Information courtesy of <strong>${producerNames.map(name =>
          escapeHtml(Object.hasOwn(aliases, name) ? aliases[name] : name)).join(', ')}</strong></div>`
        : '';
    const title = text(properties?.type) || 'CHP incident';
    return `<div class="incident-popup chp-incident-popup"><strong>${escapeHtml(title)}</strong>${fields}${updates}${attribution}</div>`;
  }

  /**
   * Extract unique producer names from STAC metadata.
   * @param {*} item Decoded STAC Item.
   * @returns {string[]} Unique nonblank producer names.
   * @pre None.
   * @post The result contains no duplicate or blank names.
   * @sideEffects None.
   */
  function producerNames(item) {
    if (!Array.isArray(item?.properties?.providers)) return [];
    const names = [];
    const seen = new Set();
    item.properties.providers.forEach(provider => {
      if (!Array.isArray(provider?.roles) || !provider.roles.includes('producer')) return;
      if (typeof provider.name !== 'string') return;
      const name = provider.name.trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    });
    return names;
  }

  /**
   * Create an inactive CHP incidents layer for a Leaflet map.
   * @pre Leaflet and the map exist.
   * @param {object} map Leaflet map.
   * @param {Function} onUpdate Callback invoked after status or warning state changes.
   * @returns {object} Leaflet layer plus public status accessors.
   * @post Adding the layer starts polling; removing it stops polling and clears markers.
   * @sideEffects Fetches public STAC metadata and GeoJSON and may abort obsolete requests.
   */
  function create(map, onUpdate) {
    const icon = L.icon({
      iconUrl: ICON_URL,
      iconSize: [26, 32],
      iconAnchor: [13, 32],
      popupAnchor: [0, -32]
    });
    let producerNamesLoaded = [];
    const layer = L.geoJSON(null, {
      pointToLayer: (_feature, latlng) => L.marker(latlng, {
        icon,
        alt: 'CHP incident'
      }),
      onEachFeature: (feature, marker) =>
        marker.bindPopup(formatPopup(feature.properties, producerNamesLoaded))
    });
    let request = null;
    let timer = null;
    let hasSnapshot = false;
    let warning = '';
    let notice = '';
    let active = false;
    let activationId = 0;
    let refreshId = 0;
    let attributionRequest = null;

    /**
     * Refresh one snapshot while preserving the prior snapshot on failure.
     * @pre The layer is enabled.
     * @post Updates the markers on a valid response or records a visible warning.
     * @sideEffects Performs public network requests and updates the Leaflet layer.
     */
    async function refresh() {
      if (request) return;
      const controller = new AbortController();
      request = controller;
      refreshId += 1;
      const currentRefreshId = refreshId;
      const previousWarning = warning;
      const previousNotice = notice;
      try {
        const dataOptions = { cache: 'no-store', signal: controller.signal };
        const attributionController = new AbortController();
        attributionRequest?.abort();
        attributionRequest = attributionController;
        const attributionPromise = fetch(STAC_ITEM_URL, {
          cache: 'no-store',
          signal: attributionController.signal
        }).then(async response => {
          if (!response.ok) throw new Error('STAC metadata unavailable.');
          return producerNames(await response.json());
        }).catch(() => null);
        const refreshActivationId = activationId;
        const response = await fetch(ASSET_URL, dataOptions);
        if (request !== controller) return;
        if (response.status === 404) throw new Error('The STAC catalog snapshot is not available yet.');
        if (!response.ok) throw new Error(`STAC catalog request failed (${response.status}).`);
        const data = validateGeoJson(await response.json());
        if (request !== controller) return;
        producerNamesLoaded = [];
        layer.clearLayers();
        layer.addData(data);
        hasSnapshot = true;
        warning = '';
        notice = data.features.length ? '' : 'No CHP incidents in the published coverage area.';
        attributionPromise.then(names => {
          if (attributionRequest === attributionController) attributionRequest = null;
          if (!active || activationId !== refreshActivationId || refreshId !== currentRefreshId) return;
          producerNamesLoaded = names;
          layer.eachLayer(marker => {
            marker.bindPopup(formatPopup(marker.feature?.properties, producerNamesLoaded));
          });
        });
      } catch (error) {
        if (request !== controller) return;
        warning = `Could not load CHP incidents. ${error.message}` +
          (hasSnapshot ? ' Showing the last loaded snapshot.' : '');
        notice = warning;
        console.error('Error loading CHP Incidents:', error);
      } finally {
        if (request === controller) {
          request = null;
          controller.abort();
          if (warning !== previousWarning || notice !== previousNotice) onUpdate();
        }
      }
    }

    layer.on({
      add() {
        active = true;
        activationId += 1;
        notice = 'Loading CHP incidents\u2026';
        refresh();
        timer = setInterval(refresh, REFRESH_INTERVAL_MS);
      },
      remove() {
        active = false;
        activationId += 1;
        clearInterval(timer);
        timer = null;
        request?.abort();
        request = null;
        attributionRequest?.abort();
        attributionRequest = null;
        layer.clearLayers();
        hasSnapshot = false;
        warning = '';
        notice = '';
      }
    });

    return {
      id: 'chp-incidents',
      layer,
      stacItemUrl: STAC_ITEM_URL,
      get loadWarning() { return { summary: warning }; },
      legendNotice: () => notice
    };
  }

  window.ChpIncidentsOverlay = { create, validateGeoJson, formatPopup };
})();
