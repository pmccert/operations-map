(() => {
  const status = document.getElementById('snowplow-status');
  if (!window.L || !window.SnowplowOverlay) {
    status.textContent = 'Could not start the snowplow map. Reload the page to try again.';
    console.error('The snowplow map requires Leaflet and the snowplow overlay.');
    return;
  }

  const center = [34.857, -119.155]; // Pine Mountain Club, in latitude/longitude.
  const startingZoom = 13; // Town and surrounding streets.
  const map = L.map('snowplow-map').setView(center, startingZoom);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' +
      ' | <a href="https://pinemountainclub.org">PMCPOA</a>' +
      ' | <a href="https://pmccert.com">PMC CERT</a>',
    maxNativeZoom: 19, // Highest native OpenStreetMap tile zoom.
    maxZoom: 20 // Allow one extra level of road detail through over-zoom.
  }).addTo(map);

  const overlay = window.SnowplowOverlay.create(map, () => {
    status.textContent = overlay.loadWarning.summary || overlay.legendNotice() || 'Street status loaded.';
  });
  const legend = document.getElementById('snowplow-legend');
  for (const style of overlay.legendItems) {
    const item = document.createElement('li');
    item.innerHTML = window.SnowplowOverlay.legendSwatch(style);
    item.append(style.label);
    legend.append(item);
  }
  overlay.layer.addTo(map);
})();
