export const giftSite = 'https://esenciacafe.es/tarjetas-regalo/mi-tarjeta/';
export const giftStyles = {
  isla:   { name: 'Tenerife', ink: '#142f40', paper: '#fff3db', heading: 'Un regalo con sabor a isla' },
  cafe:   { name: 'Café', ink: '#ffedc5', paper: '#f6e8d8', heading: 'Hoy te invitan a café' },
  fiesta: { name: 'Cumpleaños', ink: '#7e1431', paper: '#ffebe9', heading: '¡Feliz cumpleaños!' },
  jardin: { name: 'Azahar', ink: '#fff1bc', paper: '#eef3db', heading: 'Un momento para ti' }
};

export function validGiftStyle(id) {
  return typeof id === 'string' && Object.hasOwn(giftStyles,id);
}
