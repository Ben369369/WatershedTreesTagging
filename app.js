// ── All state (declared first to avoid TDZ errors) ──
let currentPos    = null;
let locationDot   = null;
let corners       = [null, null, null, null];
let samplingIdx   = null;   // which corner is being sampled (null = none)
let samplingCancel = null;  // fn to abort current sampling
let cornerMarkers = [];
let quadrantPolygon = null;
let trees         = [];
let treeMarkers   = [];
let editingId     = null;
let isSatellite   = false;

// ── Offline support ──
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ── Map setup ──
const map = L.map('map', { zoomControl: true }).setView([40.3, -74.7], 16);

const streetTile = L.tileLayer(
  'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
  { maxZoom: 22 }
);
const satelliteTile = L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  { maxZoom: 22 }
);
const labelTile = L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
  { maxZoom: 22, opacity: 0.8 }
);

streetTile.addTo(map);

// ── GPS ──
function startGPS() {
  if (!navigator.geolocation) {
    setGpsStatus('GPS: not supported', 'gps-poor');
    return;
  }
  navigator.geolocation.watchPosition(
    onGPSSuccess,
    onGPSError,
    { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 }
  );
}

function onGPSSuccess(position) {
  currentPos = {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    accuracy: position.coords.accuracy
  };

  const acc = Math.round(currentPos.accuracy);
  const quality = acc <= 4 ? 'gps-good' : acc <= 8 ? 'gps-fair' : 'gps-poor';
  setGpsStatus(`GPS: ±${acc}m`, quality);

  updateLocationDot();
  updateTagPanel();
}

function onGPSError(err) {
  setGpsStatus('GPS: error', 'gps-poor');
  console.error('GPS error:', err.message);
}

function setGpsStatus(text, cls) {
  const el = document.getElementById('gps-status');
  el.textContent = text;
  el.className = cls || '';
}

function updateLocationDot() {
  if (!currentPos) return;
  if (locationDot) map.removeLayer(locationDot);
  locationDot = L.circleMarker(
    [currentPos.lat, currentPos.lng],
    { radius: 8, fillColor: '#4a90d9', fillOpacity: 1, color: '#fff', weight: 2 }
  ).addTo(map);
}

// ── Corner pinning ──
function sampleCorner(idx) {
  // Tap same button again → cancel
  if (samplingIdx === idx && samplingCancel) {
    samplingCancel();
    return;
  }
  // Another corner is sampling → ignore
  if (samplingIdx !== null) return;
  if (!currentPos) {
    alert('Waiting for GPS fix. Try again in a moment.');
    return;
  }

  samplingIdx = idx;
  const readings = [];
  const SAMPLE_TIME = 20;
  let secondsLeft = SAMPLE_TIME;

  const btn   = document.getElementById(`corner-btn-${idx}`);
  const label = document.getElementById(`corner-label-${idx}`);

  btn.textContent = `Tap to cancel (${secondsLeft}s)`;
  btn.classList.add('sampling');

  const interval = setInterval(() => {
    if (currentPos) {
      readings.push({ lat: currentPos.lat, lng: currentPos.lng, accuracy: currentPos.accuracy });
    }
    secondsLeft--;
    btn.textContent = `Tap to cancel (${secondsLeft}s)`;

    if (secondsLeft <= 0) {
      clearInterval(interval);
      samplingCancel = null;
      samplingIdx = null;
      btn.classList.remove('sampling');
      saveAveragedCorner(idx, readings, btn, label);
    }
  }, 1000);

  samplingCancel = () => {
    clearInterval(interval);
    samplingIdx = null;
    samplingCancel = null;
    btn.textContent = 'Pin';
    btn.classList.remove('sampling');
  };
}

function saveAveragedCorner(idx, readings, btn, label) {
  if (readings.length === 0) {
    btn.textContent = 'Pin';
    return;
  }
  const sum = readings.reduce((acc, r) => {
    acc.lat += r.lat;
    acc.lng += r.lng;
    return acc;
  }, { lat: 0, lng: 0 });

  const avgLat = sum.lat / readings.length;
  const avgLng = sum.lng / readings.length;

  corners[idx] = { lat: avgLat, lng: avgLng };

  btn.textContent = '✓ Done';
  btn.disabled = true;
  label.textContent = `${avgLat.toFixed(6)}, ${avgLng.toFixed(6)}`;

  drawCorners();
}

function drawCorners() {
  cornerMarkers.forEach(m => map.removeLayer(m));
  cornerMarkers = [];
  if (quadrantPolygon) map.removeLayer(quadrantPolygon);

  corners.forEach((corner, idx) => {
    if (!corner) return;
    const marker = L.circleMarker([corner.lat, corner.lng], {
      radius: 7, fillColor: '#00c4b4', fillOpacity: 1, color: '#fff', weight: 2
    })
    .bindTooltip(`C${idx + 1}`, { permanent: true, direction: 'top' })
    .addTo(map);
    cornerMarkers.push(marker);
    document.getElementById(`corner-row-${idx}`).classList.add('done');
  });

  const allSet = corners.every(c => c !== null);
  if (allSet) {
    const latlngs = corners.map(c => [c.lat, c.lng]);
    quadrantPolygon = L.polygon(latlngs, {
      color: '#00c4b4', weight: 2,
      fillColor: '#00c4b4', fillOpacity: 0.06, dashArray: '6 4'
    }).addTo(map);
    map.fitBounds(quadrantPolygon.getBounds(), { padding: [40, 40] });
  }

  updateCornerTags();
  updateQuadInfo();
}

function updateCornerTags() {
  const [c0, c1, c2, c3] = corners;

  if (c0 && c1) {
    const w = distanceMeters(c0, c1).toFixed(1);
    document.getElementById('ctag-1').textContent = `(${w}m, 0)`;
    if (c3) {
      const h = distanceMeters(c0, c3).toFixed(1);
      document.getElementById('ctag-2').textContent = `(${w}m, ${h}m)`;
    }
  }
  if (c0 && c3) {
    const h = distanceMeters(c0, c3).toFixed(1);
    document.getElementById('ctag-3').textContent = `(0, ${h}m)`;
  }
}

function updateQuadInfo() {
  const el = document.getElementById('quad-info');
  const pinned = corners.filter(Boolean).length;
  const [c0, c1, c2, c3] = corners;

  if (pinned === 0) { el.innerHTML = ''; return; }

  if (pinned === 1) {
    el.innerHTML = `<div class="dim-next">Origin set — walk to Corner 2 along the width edge.</div>`;
    return;
  }

  const w = distanceMeters(c0, c1);

  if (pinned === 2) {
    el.innerHTML = `
      <div class="dim-row">
        <span class="dim-label">Width (C1→C2)</span>
        <span class="dim-val">${w.toFixed(2)} m</span>
      </div>
      <div class="dim-next">Walk to Corner 3 (diagonal from origin).</div>
    `;
    return;
  }

  const side23 = distanceMeters(c1, c2);

  if (pinned === 3) {
    el.innerHTML = `
      <div class="dim-row">
        <span class="dim-label">Width (C1→C2)</span>
        <span class="dim-val">${w.toFixed(2)} m</span>
      </div>
      <div class="dim-row">
        <span class="dim-label">Side  (C2→C3)</span>
        <span class="dim-val">${side23.toFixed(2)} m</span>
      </div>
      <div class="dim-next">Walk to Corner 4 to close the quadrant.</div>
    `;
    return;
  }

  // All 4 pinned — full summary
  const h      = distanceMeters(c0, c3);
  const side34 = distanceMeters(c2, c3);
  const side41 = distanceMeters(c3, c0);
  const area   = (w * h).toFixed(1);

  const widthDiff  = Math.abs(w - side34);
  const heightDiff = Math.abs(h - side23);
  const isEven     = widthDiff < 0.5 && heightDiff < 0.5;

  el.innerHTML = `
    <div class="dim-row">
      <span class="dim-label">Width  (C1→C2)</span>
      <span class="dim-val">${w.toFixed(2)} m</span>
    </div>
    <div class="dim-row">
      <span class="dim-label">Side   (C2→C3)</span>
      <span class="dim-val">${side23.toFixed(2)} m</span>
    </div>
    <div class="dim-row">
      <span class="dim-label">Width  (C3→C4)</span>
      <span class="dim-val">${side34.toFixed(2)} m</span>
    </div>
    <div class="dim-row">
      <span class="dim-label">Height (C4→C1)</span>
      <span class="dim-val">${side41.toFixed(2)} m</span>
    </div>
    <div class="dim-divider"></div>
    <div class="dim-row">
      <span class="dim-label">Area</span>
      <span class="dim-val">≈ ${area} m²</span>
    </div>
    <div class="dim-shape ${isEven ? 'dim-shape-ok' : 'dim-shape-warn'}">
      ${isEven
        ? '✓ Quadrant shape is even'
        : `⚠ Opposite sides differ — width by ${widthDiff.toFixed(1)}m, height by ${heightDiff.toFixed(1)}m`
      }
    </div>
    <div class="dim-next" style="color:#00c4b4">All 4 corners locked. Go to Tag Tree.</div>
  `;
}

function resetQuadrant() {
  if (!confirm('Reset all corners? Tree data will be kept.')) return;

  if (samplingCancel) samplingCancel(); // abort any active sampling

  corners = [null, null, null, null];
  for (let i = 0; i < 4; i++) {
    const btn = document.getElementById(`corner-btn-${i}`);
    btn.textContent = 'Pin';
    btn.disabled = false;
    btn.classList.remove('sampling');
    document.getElementById(`corner-label-${i}`).textContent = 'not set';
    document.getElementById(`corner-row-${i}`).classList.remove('done');
  }
  cornerMarkers.forEach(m => map.removeLayer(m));
  cornerMarkers = [];
  if (quadrantPolygon) map.removeLayer(quadrantPolygon);
  quadrantPolygon = null;
  document.getElementById('quad-info').innerHTML = '';
  document.getElementById('ctag-1').textContent = 'width axis →';
  document.getElementById('ctag-2').textContent = 'diagonal';
  document.getElementById('ctag-3').textContent = 'height axis ↑';
}

// ── X/Y coordinate math ──
function distanceMeters(a, b) {
  const R = 6371000;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * Math.PI / 180) *
    Math.cos(b.lat * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function getXY(pos) {
  if (!corners.every(c => c !== null)) return null;

  const origin  = corners[0];
  const xAxis   = { lat: corners[1].lat - origin.lat, lng: corners[1].lng - origin.lng };
  const yAxis   = { lat: corners[3].lat - origin.lat, lng: corners[3].lng - origin.lng };
  const treeVec = { lat: pos.lat - origin.lat, lng: pos.lng - origin.lng };

  const xLen = Math.sqrt(xAxis.lat ** 2 + xAxis.lng ** 2);
  const yLen = Math.sqrt(yAxis.lat ** 2 + yAxis.lng ** 2);

  const xRaw = (treeVec.lat * xAxis.lat + treeVec.lng * xAxis.lng) / xLen;
  const yRaw = (treeVec.lat * yAxis.lat + treeVec.lng * yAxis.lng) / yLen;

  const xMeters = (xRaw / xLen) * distanceMeters(origin, corners[1]);
  const yMeters = (yRaw / yLen) * distanceMeters(origin, corners[3]);

  const quadW = distanceMeters(origin, corners[1]);
  const quadH = distanceMeters(origin, corners[3]);

  return {
    x: xMeters.toFixed(2),
    y: yMeters.toFixed(2),
    outsideQuadrant: xMeters < 0 || yMeters < 0 || xMeters > quadW || yMeters > quadH
  };
}

// ── Persistence ──
const STORAGE_KEY = 'watershed_trees_v1';

function persistTrees() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(trees));
}

function loadPersistedTrees() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    JSON.parse(raw).forEach(t => {
      trees.push(t);
      addTreeMarker(t);
    });
    renderTreeList();
    document.getElementById('tree-count').textContent = trees.length;
  } catch (e) {
    console.warn('Could not restore saved trees:', e);
  }
}

// ── Tree tagging ──
function saveTree() {
  const tag     = document.getElementById('f-tag').value.trim();
  const species = document.getElementById('f-species').value.trim();
  const dbh     = parseFloat(document.getElementById('f-dbh').value);

  if (!tag)                      { alert('Enter a tag number.'); return; }
  if (!species)                  { alert('Enter the species.'); return; }
  if (isNaN(dbh) || dbh <= 0)   { alert('Enter a valid DBH (must be > 0).'); return; }
  if (!currentPos)               { alert('No GPS fix yet.'); return; }

  // Duplicate tag check (skip current tree when editing)
  if (trees.some(t => t.tag === tag && t.id !== editingId)) {
    alert(`Tag "${tag}" already exists. Each tree needs a unique tag number.`);
    return;
  }

  const xy = getXY(currentPos);
  if (!xy) { alert('Set all 4 corners first.'); return; }

  if (xy.outsideQuadrant) {
    const ok = confirm(
      `This tree appears to be outside the quadrant boundary.\n` +
      `Position: X ${xy.x}m, Y ${xy.y}m\n\n` +
      `Save anyway?`
    );
    if (!ok) return;
  }

  if (editingId !== null) {
    // Update existing
    const i = trees.findIndex(t => t.id === editingId);
    if (i !== -1) {
      trees[i] = {
        ...trees[i],
        tag, species, dbh,
        lat: currentPos.lat,
        lng: currentPos.lng,
        accuracy: currentPos.accuracy,
        x: xy.x,
        y: xy.y,
        updatedAt: new Date().toISOString()
      };
    }
  } else {
    // New tree
    trees.push({
      id: Date.now(),
      tag, species, dbh,
      lat: currentPos.lat,
      lng: currentPos.lng,
      accuracy: currentPos.accuracy,
      x: xy.x,
      y: xy.y,
      height_m: 1.3,
      timestamp: new Date().toISOString()
    });
  }

  persistTrees();
  rebuildTreeMarkers();
  renderTreeList();
  clearForm();
  document.getElementById('tree-count').textContent = trees.length;
  showPanel('trees');
}

function editTree(id) {
  const tree = trees.find(t => t.id === id);
  if (!tree) return;

  editingId = id;
  document.getElementById('f-tag').value     = tree.tag;
  document.getElementById('f-species').value = tree.species;
  document.getElementById('f-dbh').value     = tree.dbh;

  const btn = document.querySelector('#panel-tag .save-btn');
  btn.textContent = 'Update Tree';
  btn.classList.add('editing');

  showPanel('tag');
}

function deleteTree(id) {
  if (!confirm('Delete this tree record? This cannot be undone.')) return;
  trees = trees.filter(t => t.id !== id);
  persistTrees();
  rebuildTreeMarkers();
  renderTreeList();
  document.getElementById('tree-count').textContent = trees.length;
}

function clearForm() {
  document.getElementById('f-tag').value     = '';
  document.getElementById('f-species').value = '';
  document.getElementById('f-dbh').value     = '';
  editingId = null;
  const btn = document.querySelector('#panel-tag .save-btn');
  btn.textContent = 'Save Tree';
  btn.classList.remove('editing');
}

function addTreeMarker(tree) {
  const m = L.circleMarker([tree.lat, tree.lng], {
    radius: 6, fillColor: '#00c4b4', fillOpacity: 1, color: '#fff', weight: 2
  })
  .bindPopup(`
    <b>${escHtml(tree.tag)}</b><br>
    ${escHtml(tree.species)}<br>
    DBH: ${tree.dbh} cm<br>
    X: ${tree.x}m, Y: ${tree.y}m<br>
    GPS: ±${Math.round(tree.accuracy)}m
  `)
  .addTo(map);
  treeMarkers.push(m);
}

function rebuildTreeMarkers() {
  treeMarkers.forEach(m => map.removeLayer(m));
  treeMarkers = [];
  trees.forEach(addTreeMarker);
}

function renderTreeList() {
  const el = document.getElementById('tree-list');
  if (trees.length === 0) {
    el.innerHTML = '<p class="panel-hint">No trees tagged yet.</p>';
    return;
  }
  el.innerHTML = trees.map(t => `
    <div class="tree-item">
      <div class="tree-tag">${escHtml(t.tag)}</div>
      <div class="tree-info">
        <div class="tree-species">${escHtml(t.species)}</div>
        <div class="tree-meta">
          DBH: ${t.dbh}cm &middot;
          X: ${t.x}m Y: ${t.y}m &middot;
          ±${Math.round(t.accuracy)}m
        </div>
      </div>
      <div class="tree-actions">
        <button class="action-btn edit-btn" onclick="editTree(${t.id})" title="Edit">✎</button>
        <button class="action-btn del-btn"  onclick="deleteTree(${t.id})" title="Delete">✕</button>
      </div>
    </div>
  `).join('');
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Export CSV ──
function exportCSV() {
  if (trees.length === 0) { alert('No trees to export.'); return; }

  const headers = [
    'tag_number', 'species', 'dbh_cm',
    'x_meters', 'y_meters',
    'latitude', 'longitude', 'gps_accuracy_m',
    'height_of_measurement_m', 'timestamp'
  ];

  const rows = trees.map(t => [
    t.tag, `"${t.species}"`, t.dbh,
    t.x, t.y,
    t.lat.toFixed(8), t.lng.toFixed(8),
    Math.round(t.accuracy),
    t.height_m, t.timestamp
  ].join(','));

  const csv = [headers.join(','), ...rows].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `watershed_trees_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}

// ── Tag panel live update ──
function updateTagPanel() {
  const coordsEl = document.getElementById('f-coords');
  const xyEl     = document.getElementById('f-xy');
  if (!currentPos) return;

  coordsEl.textContent = `${currentPos.lat.toFixed(6)}, ${currentPos.lng.toFixed(6)}`;
  coordsEl.classList.add('ready');

  const xy = getXY(currentPos);
  if (xy) {
    const outside = xy.outsideQuadrant;
    xyEl.textContent = `X: ${xy.x}m, Y: ${xy.y}m${outside ? '  ⚠ outside' : ''}`;
    xyEl.classList.toggle('ready',   !outside);
    xyEl.classList.toggle('outside',  outside);
  }
}

// ── Tab switching ──
function showPanel(name) {
  document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.getElementById(`panel-${name}`).classList.add('active');
  document.querySelectorAll('.tab').forEach(t => {
    if (t.getAttribute('onclick') === `showPanel('${name}')`) t.classList.add('active');
  });
}

// ── Satellite toggle ──
function toggleSatellite() {
  isSatellite = !isSatellite;
  const btn = document.getElementById('satellite-btn');
  if (isSatellite) {
    map.removeLayer(streetTile);
    satelliteTile.addTo(map);
    labelTile.addTo(map);
    btn.classList.add('active');
  } else {
    map.removeLayer(satelliteTile);
    map.removeLayer(labelTile);
    streetTile.addTo(map);
    btn.classList.remove('active');
  }
}

// ── Locate me ──
function locateMe() {
  if (!currentPos) { alert('No GPS fix yet.'); return; }
  map.flyTo([currentPos.lat, currentPos.lng], Math.max(map.getZoom(), 19), { duration: 1.2 });
}

// ── Init ──
startGPS();
loadPersistedTrees();
