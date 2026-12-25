export const TILES = Array.from({ length: 30 }, (_, tile) => tile);
export const tileName = tile => tile >= 27
  ? ['中', '发', '白'][tile - 27]
  : (tile % 9 + 1) + ['万', '筒', '条'][Math.floor(tile / 9)];

export function tileCounts(tiles) {
  const counts = Array(30).fill(0);
  for (const tile of tiles) counts[tile]++;
  return counts;
}

function* splitGroups(counts) {
  const tile = counts.findIndex(Boolean);
  if (tile < 0) {
    yield [];
    return;
  }
  const groups = [];
  if (counts[tile] >= 3) groups.push({ kind: 'triplet', tiles: [tile, tile, tile] });
  if (tile < 27 && tile % 9 < 7 && counts[tile + 1] && counts[tile + 2]) {
    groups.push({ kind: 'sequence', tiles: [tile, tile + 1, tile + 2] });
  }
  if (tile === 27 && counts[28] && counts[29]) {
    groups.push({ kind: 'dragons', tiles: [27, 28, 29] });
  }
  for (const group of groups) {
    for (const member of group.tiles) counts[member]--;
    for (const rest of splitGroups(counts)) yield [group, ...rest];
    for (const member of group.tiles) counts[member]++;
  }
}

function* winningShapes(hand, melds) {
  if (hand.length !== 14 - melds.length * 3) return;
  const counts = tileCounts(hand);
  if (!melds.length && counts.every(count => count % 2 === 0)) {
    yield { pairs: true, quads: counts.filter(count => count === 4).length, groups: [] };
  }
  for (const tile of TILES) {
    if (counts[tile] < 2) continue;
    counts[tile] -= 2;
    for (const groups of splitGroups(counts)) yield { groups };
    counts[tile] += 2;
  }
}

export function waits(hand, melds) {
  const counts = tileCounts([...hand, ...melds.flatMap(meld => meld.tiles)]);
  return TILES.filter(tile =>
    counts[tile] < 4 && !winningShapes([...hand, tile], melds).next().done);
}

function scoreShape(hand, melds, shape, selfDraw, winTile) {
  const mouths = [];
  const fans = [];
  const addMouth = (name, value = 1) => mouths.push({ name, value });
  const addFan = (name, value) => fans.push({ name, value });
  const tiles = [...hand, ...melds.flatMap(meld => meld.tiles)];
  const counts = tileCounts(tiles);
  const handCounts = tileCounts(hand);
  const suits = [0, 1, 2].filter(suit => counts.slice(suit * 9, suit * 9 + 9).some(Boolean));
  const dragons = counts.slice(27);
  const dragonGroups = shape.groups.filter(group => group.kind === 'dragons').length;

  if (melds.every(meld => meld.kind === 'concealed' || meld.kind === 'open')) addMouth('门清');
  addMouth('上听');
  for (const [suit, name] of ['万', '筒', '条'].entries()) {
    if (!suits.includes(suit)) addMouth('断' + name);
  }
  if (!tiles.some(tile => tile < 27 && (tile % 9 === 0 || tile % 9 === 8))) addMouth('缺幺');
  for (const tile of TILES) {
    // A triplet finished by someone else's discard counts like a pong, not a concealed 坎.
    const own = handCounts[tile] - (!selfDraw && tile === winTile ? 1 : 0);
    if (own >= 3 && !(shape.pairs && handCounts[tile] === 4)) {
      addMouth(tileName(tile) + '一坎儿');
    }
  }
  for (const meld of melds) {
    const name = tileName(meld.tiles[0]);
    if (meld.kind === 'concealed') addMouth(name + '暗杠', 2);
    else if (meld.kind === 'open') addMouth(name + '明杠');
    else if (meld.kind === 'added') addMouth(name + '回头杠');
  }
  for (let index = 0; index < dragonGroups; index++) addMouth('一组中发白');
  addMouth(selfDraw ? '自摸' : '点炮胡', selfDraw ? 2 : 1);

  if (shape.pairs) {
    addFan('七对', 5);
    addMouth('七对');
    if (shape.quads >= 1) {
      addFan('豪七', 6);
      addMouth('豪七');
    }
    if (shape.quads >= 2) {
      addFan('双豪七', 7);
      addMouth('双豪七');
    }
    for (const tile of TILES.filter(tile => handCounts[tile] === 4)) {
      addMouth(tileName(tile) + '暗杠', 2);
    }
  } else {
    if (shape.groups.every(group => group.kind === 'triplet')) {
      addFan('碰碰胡', 1);
      addMouth('碰碰胡');
    }
    for (const suit of suits) {
      const starts = shape.groups.filter(group => group.kind === 'sequence')
        .map(group => group.tiles[0] - suit * 9);
      if ([0, 3, 6].every(start => starts.includes(start))) addFan('一条龙', 1);
    }
    if (melds.length === 4 && melds.some(meld => meld.kind !== 'concealed')) addFan('大吊车', 5);
  }
  if (suits.length === 1) {
    if (dragons.every(count => count === 0)) addFan('清一色', 5);
    else if (dragonGroups) addFan('真红', 4);
    else addFan('假红', 3);
  }
  if (fans.length) addFan('有番胡牌加番', 1);
  const mouthTotal = mouths.reduce((sum, item) => sum + item.value, 0);
  const fanTotal = fans.reduce((sum, item) => sum + item.value, 0);
  return { mouths, fans, mouthTotal, fanTotal, points: mouthTotal * (fanTotal || 1) };
}

export function scoreWin(hand, melds, selfDraw, winTile = null) {
  let best = null;
  for (const shape of winningShapes(hand, melds)) {
    const score = scoreShape(hand, melds, shape, selfDraw, winTile);
    if (!best || score.points > best.points) best = score;
  }
  return best;
}
