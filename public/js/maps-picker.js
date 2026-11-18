// ============================================================================
// MyMochis · MapsPicker — la capa de mapa (una sola para las 4 superficies)
// ----------------------------------------------------------------------------
// Uso:
//   import { MapsPicker } from '/js/maps-picker.js';
//   const map = new MapsPicker({ container, apiKey, mapId, readOnly: true });
//   await map.start();
//   map.addMarker({ lat, lng, title: 'Cliente', label: '📦', color: '#7BBC46' });
//
// REGLAS (2026-11-17):
//   1. Es un modulo ES de verdad: exporta la clase. Antes solo hacia
//      `window.MapsPicker = {...}`, asi que el `await import(...)` que usaban
//      el panel de tracking y el portal del domiciliario devolvia un
//      namespace VACIO: `new MapsPicker(...)` tiraba "not a constructor" y el
//      mapa nunca se montaba.
//   2. `addMarker` / `setCenter` / `setZoom` existen de verdad: las tres
//      superficies los llaman (tracking, portal del domiciliario y mapa de
//      zona) y antes no existian.
//   3. `readOnly: true` = mapa de SOLO LECTURA (seguimiento del cliente,
//      tracking del admin, mapa del domiciliario): sin pin arrastrable, sin
//      "clic para mover" y sin escribir en los inputs de lat/lng. Antes el
//      modo lectura no existia y un clic en el mapa "movia" el centro de la
//      zona de domicilio.
//   4. `start()` es OBLIGATORIO: el constructor no dibuja nada.
// ============================================================================

const LOADER_SRC = 'https://maps.googleapis.com/maps/api/js';
const FALLBACK_CENTER = { lat: 2.9273, lng: -75.2896 };
const FALLBACK_ZOOM = 12;
const ZOOM = 14;

let loaderPromise = null;

export function loadMapsLibrary(apiKey) {
    if (window.google && window.google.maps && typeof window.google.maps.importLibrary === 'function') {
      return Promise.resolve(window.google.maps);
    }
    if (!apiKey) return Promise.reject(new Error('missing_api_key'));
    if (loaderPromise) return loaderPromise;
    loaderPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `${LOADER_SRC}?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async`;
      script.async = true;
      script.onload = () => {
        if (window.google && window.google.maps) {
          resolve(window.google.maps);
        } else {
          loaderPromise = null;
          reject(new Error('maps_unavailable'));
        }
      };
      script.onerror = () => {
        loaderPromise = null;
        reject(new Error('maps_load_failed'));
      };
      document.head.appendChild(script);
    });
    return loaderPromise;
  }

  function normalizeMapId(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    if (text.length < 8) return '';
    return /^[A-Za-z0-9_-]+$/.test(text) ? text : '';
  }

  function toNumber(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function clampLatLng(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return { lat, lng };
  }

export class MapsPicker {
  constructor(options = {}) {
    this.container = options.container || null;
    this.latInput = options.latInput || null;
    this.lngInput = options.lngInput || null;
    this.addressInput = options.addressInput || null;
    this.placeIdInput = options.placeIdInput || null;
    this.statusEl = options.status || null;
    this.apiKey = options.apiKey || '';
    this.mapId = options.mapId || '';
    this.autoAddress = options.autoAddress !== false;
    this.onChange = typeof options.onChange === 'function' ? options.onChange : () => {};

    // Solo lectura: mapa de consulta (seguimiento del cliente, tracking del
    // admin, mapa del domiciliario). Sin pin arrastrable, sin "clic para
    // mover" y sin escribir en los inputs de lat/lng.
    this.readOnly = options.readOnly === true;

    this.map = null;
    this.marker = null;
    this.markerMode = null;
    this.geocoder = null;
    this.busy = false;
    this.started = false;

    // Marcadores adicionales (clientes, domiciliario, pedidos).
    // id -> { marker, position, mode, title }
    this.markers = new Map();
    this._markerSeq = 0;

    this.center = null;
    this.zoom = null;
    this._maps = null;
    this._mapsLib = null;
    this._markerLib = null;
  }

    setStatus(kind, text) {
      if (!this.statusEl) return;
      this.statusEl.textContent = text;
      this.statusEl.className = 'maps-status' + (kind ? ` maps-status--${kind}` : '');
    }

    readPoint() {
      const latRaw = String(this.latInput ? this.latInput.value : '').trim();
      const lngRaw = String(this.lngInput ? this.lngInput.value : '').trim();
      if (!latRaw && !lngRaw) return null;
      const lat = toNumber(latRaw);
      const lng = toNumber(lngRaw);
      if (lat === null || lng === null) return null;
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
      return { lat, lng };
    }

    writePoint(point) {
      if (this.latInput) this.latInput.value = Number(point.lat).toFixed(6);
      if (this.lngInput) this.lngInput.value = Number(point.lng).toFixed(6);
    }

    applyToMarker(point) {
      if (!this.marker) return;
      try {
        if (this.markerMode === 'advanced') {
          this.marker.position = { lat: point.lat, lng: point.lng };
        } else {
          this.marker.setPosition({ lat: point.lat, lng: point.lng });
        }
      } catch {}
    }

    centerOn(point) {
      if (!this.map || !point) return;
      this.setCenter(point);
    }

    /** Mueve el centro del mapa. */
    setCenter(point) {
      if (!this.map || !point) return false;
      const p = clampLatLng(Number(point.lat), Number(point.lng));
      if (!p) return false;
      this.center = p;
      try {
        if (typeof this.map.panTo === 'function') this.map.panTo({ lat: p.lat, lng: p.lng });
        else if (typeof this.map.setCenter === 'function') this.map.setCenter({ lat: p.lat, lng: p.lng });
        else return false;
        return true;
      } catch {
        return false;
      }
    }

    /** Cambia el zoom del mapa. */
    setZoom(zoom) {
      if (!this.map) return false;
      const z = Number(zoom);
      if (!Number.isFinite(z)) return false;
      this.zoom = z;
      try {
        if (typeof this.map.setZoom === 'function') this.map.setZoom(z);
        else return false;
        return true;
      } catch {
        return false;
      }
    }

    getCenter() { return this.center; }
    getZoom() { return this.zoom; }

    handleMove(point) {
      this.applyToMarker(point);
      this.writePoint(point);
      this.onChange(point);
      if (this.autoAddress) this.reverseGeocode(point);
    }

    async reverseGeocode(point) {
      if (!this.geocoder) {
        this.setStatus('ok', 'Punto actualizado. Escribí la dirección a mano si la querés.');
        return;
      }
      this.setStatus('loading', 'Buscando la dirección de ese punto…');
      try {
        const results = await this.geocoder.geocode({ location: { lat: point.lat, lng: point.lng } });
        const hit = Array.isArray(results) ? results[0] : null;
        if (!hit) {
          this.setStatus('warn', 'Punto actualizado, pero no encontramos su dirección. Escríbela a mano.');
          return;
        }
        if (this.addressInput && hit.formatted_address) this.addressInput.value = hit.formatted_address;
        if (this.placeIdInput && hit.place_id) this.placeIdInput.value = hit.place_id;
        this.setStatus('ok', 'Punto y dirección actualizados. Revisa y guarda.');
      } catch {
        this.setStatus('warn', 'Punto actualizado, pero no pudimos leer la dirección. Escríbela a mano.');
      }
    }

    async start() {
      if (this.busy || this.started) return this.started;
      if (!this.container) return false;
      this.busy = true;
      this.setStatus('loading', 'Cargando el mapa…');
      try {
        const maps = await loadMapsLibrary(this.apiKey);
        const mapsLib = await maps.importLibrary('maps');
        let markerLib = null;
        try {
          markerLib = await maps.importLibrary('marker');
        } catch {}
        const MapCtor = mapsLib.Map || maps.Map;
        if (typeof MapCtor !== 'function') throw new Error('maps_unavailable');

        const current = this.readPoint();
        const startCenter = current || FALLBACK_CENTER;
        const startZoom = current ? ZOOM : FALLBACK_ZOOM;
        const mapOptions = {
          center: { lat: startCenter.lat, lng: startCenter.lng },
          zoom: startZoom,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
        };
        const mapId = normalizeMapId(this.mapId);
        if (mapId) mapOptions.mapId = mapId;

        this.map = new MapCtor(this.container, mapOptions);
        this.center = { lat: startCenter.lat, lng: startCenter.lng };
        this.zoom = startZoom;

        const GeocoderCtor = mapsLib.Geocoder || maps.Geocoder;
        if (typeof GeocoderCtor === 'function') {
          try { this.geocoder = new GeocoderCtor(); } catch { this.geocoder = null; }
        }

        this._maps = maps;
        this._mapsLib = mapsLib;
        this._markerLib = markerLib;

        // El pin arrastrable del centro de la zona SOLO tiene sentido en el
        // mapa editable (panel de zona). En solo lectura no hay pin central y
        // un clic NO debe mover nada ni escribir en los inputs.
        if (!this.readOnly) {
          this.buildMarker(maps, mapsLib, markerLib, current || FALLBACK_CENTER);
          this.map.addListener('click', (event) => {
            const latLng = event && event.latLng;
            if (!latLng) return;
            const point = { lat: latLng.lat(), lng: latLng.lng() };
            this.handleMove(point);
          });
        }

        this.busy = false;
        this.started = true;
        this.setStatus('ok', current
          ? 'Mapa listo. Arrastrá el pin o hacé clic en el mapa para moverlo.'
          : this.readOnly
            ? 'Mapa listo.'
            : 'Mapa listo. Hacé clic en el mapa para poner el primer pin.');
        return true;
      } catch (err) {
        this.busy = false;
        this.map = null;
        this.marker = null;
        const code = err && err.message ? err.message : 'maps_load_failed';
        if (code === 'missing_api_key') {
          this.setStatus('error', 'No hay API key de Google Maps configurada. Escribí la latitud, la longitud y la dirección a mano.');
        } else if (code === 'maps_load_failed') {
          this.setStatus('error', 'No pudimos cargar Google Maps. Revisá tu conexión o usá los campos a mano.');
        } else {
          this.setStatus('error', 'Google Maps no está disponible ahora. Podés guardar la ubicación escribiéndola a mano.');
        }
        return false;
      }
    }

    buildMarker(maps, mapsLib, markerLib, position) {
      const Advanced = markerLib && markerLib.AdvancedMarkerElement;
      if (typeof Advanced === 'function' && normalizeMapId(this.mapId)) {
        try {
          const marker = new Advanced({
            map: this.map,
            position: { lat: position.lat, lng: position.lng },
            gmpDraggable: true,
            title: 'Centro de la zona de domicilio',
          });
          marker.addEventListener('gmp-dragend', () => {
            const pos = marker.position;
            if (!pos) return;
            this.handleMove({ lat: Number(pos.lat), lng: Number(pos.lng) });
          });
          this.marker = marker;
          this.markerMode = 'advanced';
          return;
        } catch {}
      }
      const Legacy = mapsLib.Marker || maps.Marker;
      if (typeof Legacy !== 'function') return;
      try {
        const marker = new Legacy({
          map: this.map,
          position: { lat: position.lat, lng: position.lng },
          draggable: true,
          title: 'Centro de la zona de domicilio',
        });
        marker.addListener('dragend', () => {
          const pos = marker.getPosition();
          if (!pos) return;
          this.handleMove({ lat: pos.lat(), lng: pos.lng() });
        });
        this.marker = marker;
        this.markerMode = 'legacy';
      } catch {}
    }

    /**
     * Agrega un marcador (cliente, domiciliario, pedido).
     *
     * @param {{lat:number,lng:number,title?:string,label?:string,color?:string,id?:string}} opts
     * @returns {string|null} el id del marcador, o null si no se pudo crear.
     */
    addMarker(opts = {}) {
      if (!this.map) return null;
      const lat = Number(opts.lat);
      const lng = Number(opts.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      const position = { lat, lng };

      const id = opts.id || `mk-${++this._markerSeq}`;
      const title = opts.title || '';
      const label = opts.label || '';
      const color = opts.color || '#62D3EC';

      const Advanced = this._markerLib && this._markerLib.AdvancedMarkerElement;
      const Legacy = this._mapsLib && (this._mapsLib.Marker || (this._maps && this._maps.Marker));

      try {
        if (typeof Advanced === 'function' && normalizeMapId(this.mapId)) {
          const content = document.createElement('div');
          content.className = 'gm-marker';
          content.style.cssText = [
            'width:34px', 'height:34px', 'border-radius:50%',
            `background:${color}`, 'color:#fff', 'font-size:16px',
            'display:flex', 'align-items:center', 'justify-content:center',
            'box-shadow:0 4px 10px rgba(0,0,0,.28)',
            'border:2px solid rgba(255,255,255,.9)',
          ].join(';');
          content.textContent = label;
          if (title) content.title = title;
          const marker = new Advanced({ map: this.map, position, content, title });
          this.markers.set(id, { marker, position, mode: 'advanced', title });
          return id;
        }
        if (typeof Legacy === 'function') {
          const marker = new Legacy({
            map: this.map,
            position,
            title,
            label: label ? { text: label, color: '#20304A', fontSize: '13px', fontWeight: '700' } : undefined,
            icon: {
              path: (this._maps && this._maps.SymbolPath && this._maps.SymbolPath.CIRCLE) || 0,
              fillColor: color,
              fillOpacity: 1,
              strokeColor: '#ffffff',
              strokeWeight: 2,
              scale: 9,
            },
          });
          this.markers.set(id, { marker, position, mode: 'legacy', title });
          return id;
        }
      } catch {
        return null;
      }
      return null;
    }

    /** Quita un marcador por id. */
    removeMarker(id) {
      const entry = this.markers.get(id);
      if (!entry) return false;
      this.markers.delete(id);
      try {
        if (entry.mode === 'advanced') entry.marker.map = null;
        else entry.marker.setMap(null);
      } catch {}
      return true;
    }

    /** Quita todos los marcadores (menos el pin central de la zona). */
    clearMarkers() {
      for (const id of Array.from(this.markers.keys())) this.removeMarker(id);
    }

    /** Mueve un marcador ya creado. */
    moveMarker(id, lat, lng) {
      const entry = this.markers.get(id);
      if (!entry) return false;
      const p = clampLatLng(Number(lat), Number(lng));
      if (!p) return false;
      entry.position = p;
      try {
        if (entry.mode === 'advanced') entry.marker.position = { lat: p.lat, lng: p.lng };
        else entry.marker.setPosition({ lat: p.lat, lng: p.lng });
      } catch {
        return false;
      }
      return true;
    }

    /** Quantos marcadores hay ahora mismo (para tests y para el debug). */
    markerCount() {
      return this.markers.size;
    }

    syncFromInputs() {
      const point = this.readPoint();
      if (!point) return;
      this.applyToMarker(point);
      this.centerOn(point);
    }

    destroy() {
      this.clearMarkers();
      if (this.marker) {
        try {
          if (this.markerMode === 'advanced') this.marker.map = null;
          else this.marker.setMap(null);
        } catch {}
      }
      this.marker = null;
      this.map = null;
      this.busy = false;
      this.started = false;
    }
}

// La forma que usaba el panel antes (script clasico). Se conserva para que
// `window.MapsPicker.create({...})` siga funcionando y no se rompa ningun
// HTML que ya exista.
if (typeof window !== 'undefined') {
  window.MapsPicker = {
    load: loadMapsLibrary,
    create(options) { return new MapsPicker(options); },
    MapsPicker,
  };
}

export default MapsPicker;
