(() => {
  const snowplow = window.SnowplowOverlay;
  const chp = window.ChpIncidentsOverlay;
  if (snowplow) {
    const legend = document.getElementById('snowplow-legend');
    for (const style of snowplow.legendItems()) {
      const item = document.createElement('li');
      item.innerHTML = snowplow.legendSwatch(style);
      item.append(style.label);
      legend.append(item);
    }
  }
  if (chp) {
    const legend = document.getElementById('snowplow-legend');
    const item = document.createElement('li');
    const pin = document.createElement('img');
    pin.src = '../../assets/chp-incident-pin.svg';
    pin.alt = '';
    pin.width = 13;
    pin.height = 16;
    item.append(pin, 'CHP incident');
    legend.append(item);
  }
  const status = document.getElementById('snowplow-status');
  const missing = document.getElementById('snowplow-missing');
  const missingSummary = document.getElementById('snowplow-missing-summary');
  const missingNames = document.getElementById('snowplow-missing-names');
  if (!window.L || !snowplow || !chp) {
    status.textContent = 'Could not start the snowplow map. Reload the page to try again.';
    console.error('The snowplow map requires Leaflet, the snowplow overlay, and the CHP overlay.');
    return;
  }

  const center = [34.857, -119.155]; // Pine Mountain Club, in latitude/longitude.
  const startingZoom = 13; // Town overview until the feed supplies mapped streets.
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const map = L.map('snowplow-map', {
    zoomAnimation: !reducedMotion, fadeAnimation: !reducedMotion, markerZoomAnimation: !reducedMotion
  }).setView(center, startingZoom);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' +
      ' | <a href="https://pinemountainclub.org">PMCPOA</a>' +
      ' | <a href="https://pmccert.com">PMC CERT</a>' +
      ' | <a href="https://cad.chp.ca.gov/">CHP</a>',
    maxNativeZoom: 19, // Highest native OpenStreetMap tile zoom.
    maxZoom: 20 // Allow one extra level of road detail through over-zoom.
  }).addTo(map);

  let needsInitialFit = true;
  map.once('movestart', () => { needsInitialFit = false; });
  let overlay = null;
  let chpOverlay = null;
  /**
   * Combine snowplow and CHP warnings and notices for the public status line.
   * @pre Both overlay configs have been created.
   * @post Sets the status element to all active load errors and nonblank feed notices, and shows the
   * missing-geometry notice with its street names only while streets are unmapped.
   * @sideEffects Updates the public status and missing-geometry DOM text.
   */
  function updateStatus() {
    const { loadError, geometryWarning, unmappedStreets } = overlay.loadWarning;
    missing.hidden = !unmappedStreets.length;
    missingSummary.textContent = geometryWarning;
    missingNames.textContent = unmappedStreets.join(', ');
    const messages = [
      loadError,
      chpOverlay?.loadWarning.summary,
      overlay.legendNotice(),
      chpOverlay?.legendNotice()
    ].filter(Boolean);
    status.textContent = [...new Set(messages)].join(' ') ||
      'Street status and CHP incidents loaded.';
    if (needsInitialFit) {
      const bounds = overlay.layer.getBounds();
      if (bounds.isValid()) {
        const padding = [16, 16]; // Pixels of space around the mapped streets.
        needsInitialFit = false;
        map.fitBounds(bounds, { padding, animate: false });
      }
    }
  }
  overlay = snowplow.create(map, updateStatus, data => {
    const streets = document.getElementById('snowplow-streets');
    streets.replaceChildren(snowplow.streetTable(data));
  });
  overlay.layer.addTo(map);
  chpOverlay = chp.create(map, updateStatus);
  chpOverlay.layer.addTo(map);

  // Tooltip content must be dismissible without moving the pointer or focus.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') missing.classList.add('dismissed');
  });
  for (const type of ['mouseleave', 'focusout', 'click']) {
    missing.addEventListener(type, () => missing.classList.remove('dismissed'));
  }
  missingSummary.addEventListener('click', () => missingSummary.focus());
})();
