export const GIFT_ARTICLE_ID = 'esencia-tarjeta-regalo';

export function hasGiftArticle(items = []) {
  return items.some(item => item.id === GIFT_ARTICLE_ID);
}
