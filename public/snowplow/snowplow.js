(() => {
  const snowplow = window.SnowplowOverlay;
  if (snowplow) {
    const legend = document.getElementById('snowplow-legend');
    for (const style of snowplow.legendItems()) {
      const item = document.createElement('li');
      item.innerHTML = snowplow.legendSwatch(style);
      item.append(style.label);
      legend.append(item);
    }
  }
  const status = document.getElementById('snowplow-status');
  if (!window.L || !snowplow) {
    status.textContent = 'Could not start the snowplow map. Reload the page to try again.';
    console.error('The snowplow map requires Leaflet and the snowplow overlay.');
    return;
  }

  const center = [34.857, -119.155]; // Pine Mountain Club, in latitude/longitude.
  const startingZoom = 13; // Town overview until the feed supplies mapped streets.
  const map = L.map('snowplow-map').setView(center, startingZoom);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' +
      ' | <a href="https://pinemountainclub.org">PMCPOA</a>' +
      ' | <a href="https://pmccert.com">PMC CERT</a>',
    maxNativeZoom: 19, // Highest native OpenStreetMap tile zoom.
    maxZoom: 20 // Allow one extra level of road detail through over-zoom.
  }).addTo(map);

  let needsInitialFit = true;
  map.once('movestart', () => { needsInitialFit = false; });
  const overlay = snowplow.create(map, () => {
    status.textContent = overlay.loadWarning.summary || overlay.legendNotice() || 'Street status loaded.';
    if (needsInitialFit) {
      const bounds = overlay.layer.getBounds();
      if (bounds.isValid()) {
        const padding = [16, 16]; // Pixels of space around the mapped streets.
        needsInitialFit = false;
        map.fitBounds(bounds, { padding, animate: false });
      }
    }
  });
  overlay.layer.addTo(map);
})();
