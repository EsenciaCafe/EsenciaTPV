export const giftSite = 'https://esenciacafe.es/tarjetas-regalo/mi-tarjeta/';
// A design ID belongs to an individual delivery. Keep issued links immutable.
export const legacyGiftStyles = {
  isla:   { name: 'Tenerife', ink: '#123db5', paper: '#fff1c9', heading: 'Un regalo con sabor a isla' },
  cafe:   { name: 'Café', ink: '#431f18', paper: '#ffbd70', heading: 'Hoy te invitan a café' },
  fiesta: { name: 'Cumpleaños', ink: '#ae102c', paper: '#ffbccb', heading: '¡Feliz cumpleaños!' },
  jardin: { name: 'Azahar', ink: '#084839', paper: '#ffedab', heading: 'Un momento para ti' }
};

export const menuStyles = {
  matcha:   { name: 'Matcha', ink: '#2c3720', paper: '#e7ebd2', heading: 'Un momento para ti' },
  cafes:    { name: 'Cafés', ink: '#40291f', paper: '#eedeca', heading: 'Hoy te invitan a café' },
  pancakes: { name: 'Pancakes', ink: '#46252c', paper: '#f5dedb', heading: 'Un regalo para endulzarte el día' },
  negra:    { name: 'Negra', ink: '#181818', paper: '#ebe6de', heading: 'Un regalo de Esencia para ti' },
  cumple:   { name: 'Cumpleaños', ink: '#701e3b', paper: '#f5dee3', heading: '¡Feliz cumpleaños!' }
};
export const giftStyles = { ...legacyGiftStyles, ...menuStyles };

export function validGiftStyle(id) {
  return typeof id === 'string' && Object.hasOwn(giftStyles,id);
}
