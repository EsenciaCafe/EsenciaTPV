export const giftSite = 'https://esenciacafe.es/tarjetas-regalo/mi-tarjeta/';
export const giftStyles = {
  isla:   { name: 'Tenerife', ink: '#123db5', paper: '#fff1c9', heading: 'Un regalo con sabor a isla' },
  cafe:   { name: 'Café', ink: '#431f18', paper: '#ffbd70', heading: 'Hoy te invitan a café' },
  fiesta: { name: 'Cumpleaños', ink: '#ae102c', paper: '#ffbccb', heading: '¡Feliz cumpleaños!' },
  jardin: { name: 'Azahar', ink: '#084839', paper: '#ffedab', heading: 'Un momento para ti' }
};

export function validGiftStyle(id) {
  return typeof id === 'string' && Object.hasOwn(giftStyles,id);
}
