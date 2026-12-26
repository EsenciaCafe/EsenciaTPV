export const GIFT_ARTICLE_ID = 'esencia-tarjeta-regalo';

export function hasGiftArticle(items = []) {
  return items.some(item => item.id === GIFT_ARTICLE_ID);
}

export function hasDiscountedGift(items) {
  return items.some(item => item.id === GIFT_ARTICLE_ID && Number(item.discountPercent) > 0);
}

export function giftDiscountCents(unitCents, quantity, percent) {
  return Math.round(unitCents * quantity * percent / 100);
}
