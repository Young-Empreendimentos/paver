// Detecção de contorno por flood-fill (estilo BOUNDARY do AutoCAD).
// Rasteriza as linhas (projeto + auxiliares) como "paredes", preenche a partir
// do clique e extrai o contorno da região fechada. Trabalha em coords "geo"
// (as mesmas do viewBox / polylines do mapa).

export type ViewBox = { minX: number; minY: number; width: number; height: number };
type Pt = { x: number; y: number };

export type PreencherResult =
  | { ok: true; outline: number[][] } // contorno em coords geo
  | { ok: false; motivo: 'aberto' | 'vazio' };

interface Opts {
  polylines: number[][][]; // paredes do projeto (coords geo)
  aux: number[][][]; // linhas auxiliares (coords geo)
  viewBox: ViewBox;
  click: Pt; // ponto clicado (coords geo)
  maxDim?: number; // resolução máxima do raster
}

export function preencherArea(opts: Opts): PreencherResult {
  const { viewBox: vb, click } = opts;
  if (!vb || vb.width <= 0 || vb.height <= 0) return { ok: false, motivo: 'vazio' };

  const maxDim = opts.maxDim ?? 2200;
  const aspect = vb.width / vb.height;
  let W: number, H: number;
  if (aspect >= 1) {
    W = maxDim;
    H = Math.max(4, Math.round(maxDim / aspect));
  } else {
    H = maxDim;
    W = Math.max(4, Math.round(maxDim * aspect));
  }

  const wall = new Uint8Array(W * H);
  const gx = (x: number) => ((x - vb.minX) / vb.width) * (W - 1);
  const gy = (y: number) => ((y - vb.minY) / vb.height) * (H - 1);

  // parede fina de 1px (Bresenham); ao dar um passo diagonal, fecha o canto
  // com uma célula ortogonal p/ o flood 4-conexo não vazar nas quinas a 45°.
  const plot = (x: number, y: number) => {
    if (x >= 0 && x < W && y >= 0 && y < H) wall[y * W + x] = 1;
  };
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    for (;;) {
      plot(x0, y0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      let mx = false, my = false;
      if (e2 > -dy) { err -= dy; x0 += sx; mx = true; }
      if (e2 < dx) { err += dx; y0 += sy; my = true; }
      if (mx && my) plot(x0 - sx, y0); // fecha o canto da diagonal
    }
  };
  const drawPolys = (polys: number[][][]) => {
    for (const seg of polys) {
      for (let i = 0; i + 1 < seg.length; i++) {
        line(gx(seg[i][0]), gy(seg[i][1]), gx(seg[i + 1][0]), gy(seg[i + 1][1]));
      }
    }
  };
  drawPolys(opts.polylines);
  drawPolys(opts.aux);

  // reforço nas PONTAS das linhas auxiliares (disco ~2px) p/ conectar na linha do
  // projeto mesmo com pequena folga — sem engrossar o resto (mantém a precisão)
  const cap = (cx: number, cy: number, r: number) => {
    const xi = Math.round(cx), yi = Math.round(cy);
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r) plot(xi + dx, yi + dy);
  };
  for (const seg of opts.aux) {
    if (seg.length < 1) continue;
    const a = seg[0], b = seg[seg.length - 1];
    cap(gx(a[0]), gy(a[1]), 2);
    cap(gx(b[0]), gy(b[1]), 2);
  }

  // ponto de partida (se caiu na parede, procura um livre em volta)
  let sx = Math.round(gx(click.x));
  let sy = Math.round(gy(click.y));
  const livre = (x: number, y: number) => x >= 0 && x < W && y >= 0 && y < H && wall[y * W + x] === 0;
  if (!livre(sx, sy)) {
    let achou = false;
    for (let r = 1; r <= 6 && !achou; r++) {
      for (let dy = -r; dy <= r && !achou; dy++)
        for (let dx = -r; dx <= r && !achou; dx++) {
          if (livre(sx + dx, sy + dy)) { sx += dx; sy += dy; achou = true; }
        }
    }
    if (!achou) return { ok: false, motivo: 'vazio' };
  }

  // flood fill 4-conexo; se tocar a borda do raster, a região está aberta
  const filled = new Uint8Array(W * H);
  const stack: number[] = [sy * W + sx];
  filled[sy * W + sx] = 1;
  let tocouBorda = false;
  while (stack.length) {
    const idx = stack.pop()!;
    const x = idx % W, y = (idx - x) / W;
    if (x === 0 || y === 0 || x === W - 1 || y === H - 1) tocouBorda = true;
    const viz = [idx - 1, idx + 1, idx - W, idx + W];
    const xs = [x - 1, x + 1, x, x];
    for (let k = 0; k < 4; k++) {
      const nx = xs[k];
      if (nx < 0 || nx >= W) continue;
      const n = viz[k];
      if (n < 0 || n >= W * H) continue;
      if (filled[n] || wall[n]) continue;
      filled[n] = 1;
      stack.push(n);
    }
  }
  if (tocouBorda) return { ok: false, motivo: 'aberto' };

  // dilata 1px para dentro da parede: o contorno encosta na linha (não para 1px antes)
  const grown = filled.slice();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!wall[i] || filled[i]) continue;
      const viz =
        (x > 0 && filled[i - 1]) ||
        (x < W - 1 && filled[i + 1]) ||
        (y > 0 && filled[i - W]) ||
        (y < H - 1 && filled[i + W]);
      if (viz) grown[i] = 1;
    }
  }
  filled.set(grown);

  // extrai as arestas de contorno (entre célula preenchida e vazia/parede)
  // cantos no reticulado (W+1)x(H+1); chave = cy*(W+1)+cx
  const CW = W + 1;
  const adj = new Map<number, number[]>();
  const addEdge = (a: number, b: number) => {
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  };
  const corner = (cx: number, cy: number) => cy * CW + cx;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!filled[y * W + x]) continue;
      const up = y > 0 ? filled[(y - 1) * W + x] : 0;
      const dn = y < H - 1 ? filled[(y + 1) * W + x] : 0;
      const lf = x > 0 ? filled[y * W + (x - 1)] : 0;
      const rt = x < W - 1 ? filled[y * W + (x + 1)] : 0;
      if (!up) addEdge(corner(x, y), corner(x + 1, y));
      if (!dn) addEdge(corner(x, y + 1), corner(x + 1, y + 1));
      if (!lf) addEdge(corner(x, y), corner(x, y + 1));
      if (!rt) addEdge(corner(x + 1, y), corner(x + 1, y + 1));
    }
  }
  if (adj.size === 0) return { ok: false, motivo: 'vazio' };

  // percorre o maior laço
  const used = new Set<string>();
  const ekey = (a: number, b: number) => (a < b ? a + '_' + b : b + '_' + a);
  let melhor: number[] = [];
  for (const inicio of adj.keys()) {
    if ([...(adj.get(inicio) || [])].every(n => used.has(ekey(inicio, n)))) continue;
    const loop: number[] = [];
    let atual = inicio;
    let anterior = -1;
    for (let guard = 0; guard < adj.size * 4 + 10; guard++) {
      loop.push(atual);
      const vizinhos = adj.get(atual) || [];
      let prox = -1;
      for (const n of vizinhos) {
        if (n === anterior) continue;
        if (used.has(ekey(atual, n))) continue;
        prox = n;
        break;
      }
      if (prox === -1) {
        // tenta qualquer aresta não usada (inclui voltar)
        for (const n of vizinhos) {
          if (!used.has(ekey(atual, n))) { prox = n; break; }
        }
      }
      if (prox === -1) break;
      used.add(ekey(atual, prox));
      anterior = atual;
      atual = prox;
      if (atual === inicio) break;
    }
    if (loop.length > melhor.length) melhor = loop;
  }
  if (melhor.length < 4) return { ok: false, motivo: 'vazio' };

  // converte cantos -> px -> geo, com simplificação (Douglas-Peucker)
  const pxPts = melhor.map(k => {
    const cx = k % CW, cy = (k - cx) / CW;
    return [cx, cy] as [number, number];
  });
  const simpl = douglasPeucker(pxPts, 2.5);
  const outline = simpl.map(([cx, cy]) => [
    vb.minX + (cx / W) * vb.width,
    vb.minY + (cy / H) * vb.height,
  ]);
  if (outline.length < 3) return { ok: false, motivo: 'vazio' };
  return { ok: true, outline };
}

// Douglas-Peucker iterativo (em px)
function douglasPeucker(pts: [number, number][], eps: number): [number, number][] {
  const n = pts.length;
  if (n < 3) return pts;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let maxD = -1, idx = -1;
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const d = Math.abs((px - ax) * dy - (py - ay) * dx) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx]);
      stack.push([idx, b]);
    }
  }
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
}
