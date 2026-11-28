const suits = ['万', '筒', '条'];
const dragons = ['中', '发', '白'];
export const TILE_ASSET_IDS = [
  ...['m', 'p', 's'].flatMap(suit => Array.from({ length: 9 }, (_, rank) => suit + (rank + 1))),
  'z7', 'z6', 'z5b',
];
export const TILE_ASSET_DIRECTORY = '/assets/tiles/svg/';

export function nameOf(tile) {
  return tile >= 27 ? dragons[tile - 27] : (tile % 9 + 1) + suits[Math.floor(tile / 9)];
}

export function tileFace(tile, { action = false, drawn = false, marked = false, selected = false } = {}) {
  const hidden = tile === null;
  const id = hidden ? 'back' : TILE_ASSET_IDS[tile];
  const label = hidden ? '背面牌' : nameOf(tile);
  const classes = ['tile', hidden && 'back', drawn && 'drawn', marked && 'marked', selected && 'selected']
    .filter(Boolean).join(' ');
  const face = '<img class="tile-art" src="' + TILE_ASSET_DIRECTORY + id +
    '.svg" width="324" height="464" alt="" draggable="false">';
  if (action) {
    return '<button class="' + classes + '" type="button" data-tile="' + tile +
      '" aria-pressed="' + selected + '" aria-label="' + label + '">' + face + '</button>';
  }
  return '<span class="' + classes + '" role="img" aria-label="' + label + '">' + face + '</span>';
}
