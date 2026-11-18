// ============================================================================
// MyMochis · Stub de Google Maps JS API para el E2E.
//
// Que es y por que existe:
//   El mapa de reparto (cliente, admin y domiciliario) depende de la API de
//   Google Maps, que exige una key de pago y no se puede verificar en CI.
//   Antes de este stub el mapa NO se podia testear: la superficie de codigo
//   mas importante del reparto estaba sin cobertura.
//
// Que hace:
//   Intercepta el loader `https://maps.googleapis.com/maps/api/js` y sirve una
//   implementacion minima pero FUNCTIONAL de la API: Map, Marker,
//   AdvancedMarkerElement, Geocoder e importLibrary.
//
// Como se verifica:
//   Deja en `window.__gmapsStub` el registro de todo lo que se pidio:
//   mapas creados, marcadores puestos y sus posiciones. El test lee ese
//   registro y comprueba que el mapa se monto y que los pines estan donde
//   deben (el destino y el domiciliario).
// ============================================================================

const STUB = `
(function () {
  'use strict';

  var state = {
    maps: [],        // instancias de Map creadas
    markers: [],     // todos los marcadores (avanzados y legacy)
    libraries: [],   // importLibrary() pedidos
    mapId: null,
  };
  window.__gmapsStub = state;

  function latLng(p) {
    return {
      lat: function () { return Number(p.lat); },
      lng: function () { return Number(p.lng); },
    };
  }

  function StubMap(container, opts) {
    this.container = container;
    this.options = opts || {};
    this.center = opts && opts.center ? opts.center : { lat: 0, lng: 0 };
    this.zoom = opts && opts.zoom != null ? opts.zoom : 12;
    this.listeners = {};
    this.mapId = (opts && opts.mapId) || null;
    state.maps.push(this);
  }
  StubMap.prototype.addListener = function (evt, fn) {
    (this.listeners[evt] = this.listeners[evt] || []).push(fn);
  };
  StubMap.prototype.panTo = function (p) { this.center = { lat: p.lat, lng: p.lng }; };
  StubMap.prototype.setCenter = function (p) { this.center = { lat: p.lat, lng: p.lng }; };
  StubMap.prototype.getCenter = function () { return latLng(this.center); };
  StubMap.prototype.setZoom = function (z) { this.zoom = z; };
  StubMap.prototype.getZoom = function () { return this.zoom; };

  function StubMarker(opts) {
    this.options = opts || {};
    this.position = opts && opts.position ? { lat: Number(opts.position.lat), lng: Number(opts.position.lng) } : null;
    this.map = opts && opts.map ? opts.map : null;
    this.title = opts && opts.title;
    this.listeners = {};
    state.markers.push(this);
  }
  StubMarker.prototype.setPosition = function (p) {
    this.position = { lat: Number(p.lat), lng: Number(p.lng) };
  };
  StubMarker.prototype.getPosition = function () { return this.position ? latLng(this.position) : null; };
  StubMarker.prototype.setMap = function (m) { this.map = m; };
  StubMarker.prototype.addListener = function (evt, fn) {
    (this.listeners[evt] = this.listeners[evt] || []).push(fn);
  };

  function StubAdvancedMarker(opts) {
    this.options = opts || {};
    this.position = opts && opts.position ? { lat: Number(opts.position.lat), lng: Number(opts.position.lng) } : null;
    this.map = opts && opts.map ? opts.map : null;
    this.content = opts && opts.content;
    this.title = opts && opts.title;
    this.listeners = {};
    state.markers.push(this);
  }
  StubAdvancedMarker.prototype.addEventListener = function (evt, fn) {
    (this.listeners[evt] = this.listeners[evt] || []).push(fn);
  };
  StubAdvancedMarker.prototype.setMap = function (m) { this.map = m; };

  function StubGeocoder() {}
  StubGeocoder.prototype.geocode = function (req) {
    return Promise.resolve([{
      formatted_address: 'Dirección de prueba 123, Neiva, Huila',
      place_id: 'stub-place-id',
      location: req && req.location,
    }]);
  };

  var mapsLib = {
    Map: StubMap,
    Marker: StubMarker,
    Geocoder: StubGeocoder,
  };
  var markerLib = {
    AdvancedMarkerElement: StubAdvancedMarker,
  };

  window.google = window.google || {};
  window.google.maps = {
    Map: StubMap,
    Marker: StubMarker,
    Geocoder: StubGeocoder,
    SymbolPath: { CIRCLE: 0, FORWARD_CLOSED_ARROW: 1 },
    importLibrary: function (name) {
      state.libraries.push(name);
      if (name === 'marker') return Promise.resolve(markerLib);
      if (name === 'maps') return Promise.resolve(mapsLib);
      return Promise.resolve({});
    },
  };
})();
`;

export const MAPS_STUB_SCRIPT = STUB;
export default STUB;
