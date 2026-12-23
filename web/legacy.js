// Navegadores que no pueden con la app completa pasan al modo sencillo. En sintaxis antigua a
// propósito: es lo único que esos navegadores alcanzan a leer.
(function () {
  if (!('noModule' in document.createElement('script')) || !Element.prototype.replaceChildren) location.replace('/simple');
})();
