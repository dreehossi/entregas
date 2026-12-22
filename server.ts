// Entregas Luanda - servidor MVP (Bun nativo, sem dependências).
// Os dados ficam em memória: apagam-se quando o serviço reinicia (plano gratuito do Render).
import { createHash, timingSafeEqual } from "node:crypto";
import { join } from "node:path";

// ---------- tipos ----------
type Ponto = { texto: string; lat: number; lng: number };
type Status = "aberto" | "aceito" | "recolhida" | "entregue" | "cancelado";
type Kyc = "pendente" | "aprovado" | "rejeitado" | "suspenso";
type Order = {
  id: string; token: string; pin: string;
  cliente: { nome: string; telefone: string };
  descricao: string; origem: Ponto; destino: Ponto;
  distanciaKm: number; duracaoMin: number; preco: number;
  status: Status; pago: boolean; metodo?: string; referencia?: string;
  courierId?: string; cLat?: number; cLng?: number; cAt?: number;
  criadoEm: number; aceiteEm?: number; recolhidaEm?: number; entregueEm?: number;
  avaliacao?: { estrelas: number; comentario: string; em: number };
};
type Courier = {
  id: string; nome: string; telefone: string; doc: string; selfie: string;
  kyc: Kyc; motivo?: string; criadoEm: number; revistoEm?: number;
};
type Stats = { entregas: number; ganhos: number; avaliacoes: number; media: number | null; ativas: number };

// ---------- configuração ----------
const PORT = Number(process.env.PORT ?? 3000);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? "";
const COMISSAO = 0.1;
const LUANDA = { latMin: -9.15, latMax: -8.6, lngMin: 13.0, lngMax: 13.7 };
const MAX_FICHEIRO = 5 * 1024 * 1024;
const MAX_ATIVAS = 2;
const MAX_PEDIDOS = 3000;
const MAX_ENTREGADORES = 500;
const PUBLIC_DIR = join(import.meta.dir, "public");
const UPLOADS_DIR = join(import.meta.dir, "uploads");
const METODOS = ["express", "unitel", "referencia", "dinheiro"];

const orders = new Map<string, Order>();
const couriers = new Map<string, Courier>();
const registoAdmin: { em: number; acao: string; entregador: string; motivo?: string }[] = [];

// ---------- utilitários ----------
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const erro = (msg: string, status = 400) => json({ erro: msg }, status);

async function corpo(req: Request): Promise<Record<string, any>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? (b as Record<string, any>) : {};
  } catch {
    return {};
  }
}

const sha = (s: string) => createHash("sha256").update(s).digest();
const igual = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));
const txt = (v: unknown, max: number) =>
  String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
const arred1 = (n: number) => Math.round(n * 10) / 10;
const ganhoDe = (preco: number) => Math.round(preco * (1 - COMISSAO));

const rad = (g: number) => (g * Math.PI) / 180;
function haversine(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// Limites de frequência em memória.
const eventos = new Map<string, number[]>();
function contar(chave: string, ms: number) {
  const agora = Date.now();
  const l = (eventos.get(chave) ?? []).filter((t) => agora - t < ms);
  eventos.set(chave, l);
  return l.length;
}
function registar(chave: string) {
  const l = eventos.get(chave) ?? [];
  l.push(Date.now());
  eventos.set(chave, l);
}
function permitir(chave: string, max: number, ms: number) {
  if (contar(chave, ms) >= max) return false;
  registar(chave);
  return true;
}
setInterval(() => {
  for (const k of [...eventos.keys()]) if (contar(k, 3_600_000) === 0) eventos.delete(k);
}, 600_000);

function ipDe(req: Request, srv: any) {
  const xf = req.headers.get("x-forwarded-for");
  if (xf) return xf.split(",")[0].trim();
  return srv.requestIP?.(req)?.address ?? "desconhecido";
}

function dentroDeLuanda(lat: number, lng: number) {
  return lat >= LUANDA.latMin && lat <= LUANDA.latMax && lng >= LUANDA.lngMin && lng <= LUANDA.lngMax;
}
function ponto(v: any): Ponto | null {
  if (!v || typeof v !== "object") return null;
  const lat = num(v.lat), lng = num(v.lng);
  const texto = txt(v.texto, 140);
  if (!texto || !dentroDeLuanda(lat, lng)) return null;
  return { texto, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}

// ---------- estatísticas e vistas ----------
function statsMap(): Map<string, Stats> {
  const soma = new Map<string, number>();
  const m = new Map<string, Stats>();
  for (const o of orders.values()) {
    if (!o.courierId) continue;
    let s = m.get(o.courierId);
    if (!s) {
      s = { entregas: 0, ganhos: 0, avaliacoes: 0, media: null, ativas: 0 };
      m.set(o.courierId, s);
    }
    if (o.status === "entregue") {
      s.entregas++;
      s.ganhos += ganhoDe(o.preco);
    }
    if (o.status === "aceito" || o.status === "recolhida") s.ativas++;
    if (o.avaliacao) {
      s.avaliacoes++;
      soma.set(o.courierId, (soma.get(o.courierId) ?? 0) + o.avaliacao.estrelas);
    }
  }
  for (const [id, s] of m) if (s.avaliacoes) s.media = arred1((soma.get(id) ?? 0) / s.avaliacoes);
  return m;
}
const vazio = (): Stats => ({ entregas: 0, ganhos: 0, avaliacoes: 0, media: null, ativas: 0 });

const live = (o: Order) => ({ id: o.id, status: o.status, cLat: o.cLat ?? null, cLng: o.cLng ?? null, cAt: o.cAt ?? null });
const emitir = (srv: any, o: Order) => srv.publish(o.id, JSON.stringify({ type: "live", ...live(o) }));

function vistaCliente(o: Order, sm: Map<string, Stats>) {
  const c = o.courierId ? couriers.get(o.courierId) : undefined;
  const s = (o.courierId && sm.get(o.courierId)) || vazio();
  const andamento = o.status === "aceito" || o.status === "recolhida";
  return {
    id: o.id, descricao: o.descricao, origem: o.origem, destino: o.destino,
    distanciaKm: o.distanciaKm, duracaoMin: o.duracaoMin, preco: o.preco,
    status: o.status, pago: o.pago, metodo: o.metodo ?? null,
    pin: o.status === "entregue" || o.status === "cancelado" ? null : o.pin,
    criadoEm: o.criadoEm, aceiteEm: o.aceiteEm ?? null, recolhidaEm: o.recolhidaEm ?? null, entregueEm: o.entregueEm ?? null,
    avaliacao: o.avaliacao ?? null,
    cliente: o.cliente.nome,
    entregador: c ? { nome: c.nome.split(" ")[0], telefone: andamento ? c.telefone : null, media: s.media, avaliacoes: s.avaliacoes, entregas: s.entregas } : null,
    cLat: andamento ? o.cLat ?? null : null, cLng: andamento ? o.cLng ?? null : null,
  };
}

function vistaEntregador(o: Order, verificado: boolean, proprio = false) {
  const oculto = { texto: "Visível depois da verificação", lat: null, lng: null };
  const andamento = o.status === "aceito" || o.status === "recolhida";
  return {
    cliente: proprio && andamento ? { nome: o.cliente.nome, telefone: o.cliente.telefone } : null,
    id: o.id, descricao: o.descricao,
    origem: verificado ? o.origem : oculto, destino: verificado ? o.destino : oculto,
    distanciaKm: o.distanciaKm, duracaoMin: o.duracaoMin, preco: o.preco, ganho: ganhoDe(o.preco),
    status: o.status, pago: o.pago, metodo: o.metodo ?? null,
    criadoEm: o.criadoEm, entregueEm: o.entregueEm ?? null,
    avaliacao: o.avaliacao ? { estrelas: o.avaliacao.estrelas, comentario: o.avaliacao.comentario } : null,
  };
}

function vistaAdminOrder(o: Order) {
  const c = o.courierId ? couriers.get(o.courierId) : undefined;
  return {
    id: o.id, descricao: o.descricao, origem: o.origem.texto, destino: o.destino.texto,
    cliente: o.cliente.nome + " · " + o.cliente.telefone,
    distanciaKm: o.distanciaKm, preco: o.preco, comissao: o.preco - ganhoDe(o.preco),
    status: o.status, pago: o.pago, metodo: o.metodo ?? null, criadoEm: o.criadoEm,
    entregador: c ? c.nome : null, avaliacao: o.avaliacao ?? null,
  };
}

function podar() {
  if (orders.size <= MAX_PEDIDOS) return;
  const antigos = [...orders.values()]
    .filter((o) => o.status === "entregue" || o.status === "cancelado")
    .sort((a, b) => a.criadoEm - b.criadoEm);
  for (const o of antigos.slice(0, Math.max(100, orders.size - MAX_PEDIDOS))) orders.delete(o.id);
}

const diaLuanda = (t: number) => new Date(t + 3_600_000).toISOString().slice(0, 10);
function resumo() {
  const lista = [...orders.values()];
  const por = { aberto: 0, aceito: 0, recolhida: 0, entregue: 0, cancelado: 0 } as Record<Status, number>;
  let bruto = 0, online = 0, dinheiro = 0, somaNotas = 0, nNotas = 0;
  for (const o of lista) {
    por[o.status]++;
    if (o.status === "entregue") bruto += o.preco;
    if (o.pago) online++;
    else if (o.metodo === "dinheiro") dinheiro++;
    if (o.avaliacao) { somaNotas += o.avaliacao.estrelas; nNotas++; }
  }
  const ent = { pendente: 0, aprovado: 0, rejeitado: 0, suspenso: 0 } as Record<Kyc, number>;
  for (const c of couriers.values()) ent[c.kyc]++;
  const dias: { dia: string; pedidos: number; entregues: number }[] = [];
  for (let i = 6; i >= 0; i--) dias.push({ dia: diaLuanda(Date.now() - i * 86_400_000), pedidos: 0, entregues: 0 });
  for (const o of lista) {
    const d = dias.find((x) => x.dia === diaLuanda(o.criadoEm));
    if (d) { d.pedidos++; if (o.status === "entregue") d.entregues++; }
  }
  return {
    pedidos: { total: lista.length, ...por, emCurso: por.aceito + por.recolhida },
    entregadores: { total: couriers.size, ...ent },
    financeiro: { bruto, comissao: Math.round(bruto * COMISSAO), comissaoPercent: COMISSAO * 100, pagosOnline: online, emDinheiro: dinheiro },
    avaliacaoMedia: nNotas ? arred1(somaNotas / nNotas) : null, avaliacoes: nNotas,
    porDia: dias,
  };
}

// ---------- ficheiros ----------
function tipoImagem(b: Uint8Array): "jpg" | "png" | "webp" | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return "webp";
  return null;
}
async function guardarImagem(f: File, prefixo: string): Promise<string | null> {
  const ext = tipoImagem(new Uint8Array(await f.slice(0, 12).arrayBuffer()));
  if (!ext) return null;
  const nome = `${prefixo}-${crypto.randomUUID()}.${ext}`;
  await Bun.write(join(UPLOADS_DIR, nome), f);
  return nome;
}

function comSeguranca(res: Response) {
  res.headers.set("x-content-type-options", "nosniff");
  res.headers.set("referrer-policy", "same-origin");
  res.headers.set("x-frame-options", "DENY");
  return res;
}

async function estatico(pathname: string) {
  let p: string;
  try { p = decodeURIComponent(pathname); } catch { return erro("pedido inválido", 400); }
  if (p === "/") p = "/index.html";
  if (p.includes("..") || p.includes("\\") || p.includes("\0")) return erro("pedido inválido", 400);
  const f = Bun.file(join(PUBLIC_DIR, p));
  if (!(await f.exists())) return new Response("Página não encontrada", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(f, { headers: { "cache-control": "no-cache" } });
}

// ---------- servidor ----------
const server = Bun.serve({
  port: PORT,
  async fetch(req, srv) {
    if (new URL(req.url).pathname === "/ws") {
      if (srv.upgrade(req)) return undefined;
      return comSeguranca(erro("Pedido WebSocket inválido.", 400));
    }
    try {
      return comSeguranca(await tratar(req, srv));
    } catch (e) {
      console.error("erro", e);
      return comSeguranca(erro("Erro interno do servidor.", 500));
    }
  },
  websocket: {
    maxPayloadLength: 2048,
    idleTimeout: 120,
    message(ws, raw) {
      let d: any;
      try { d = JSON.parse(String(raw)); } catch { return; }
      if (!d || typeof d !== "object") return;
      if (d.type === "ping") { ws.send('{"type":"pong"}'); return; }
      const o = orders.get(String(d.id));
      if (!o) return;
      if (d.type === "watch") {
        const dono = typeof d.token === "string" && igual(d.token, o.token);
        const entregador = typeof d.courierId === "string" && o.courierId === d.courierId;
        if (!dono && !entregador) { ws.send('{"type":"erro","erro":"sem permissão"}'); return; }
        ws.subscribe(o.id);
        ws.send(JSON.stringify({ type: "live", ...live(o) }));
        return;
      }
      if (d.type === "pos") {
        if (typeof d.courierId !== "string" || o.courierId !== d.courierId) return;
        if (o.status !== "aceito" && o.status !== "recolhida") return;
        const lat = num(d.lat), lng = num(d.lng);
        if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) return;
        const agora = Date.now();
        if (o.cAt && agora - o.cAt < 1500) return;
        o.cLat = Math.round(lat * 1e6) / 1e6; o.cLng = Math.round(lng * 1e6) / 1e6; o.cAt = agora;
        emitir(server, o);
      }
    },
  },
});

async function tratar(req: Request, srv: any): Promise<Response> {
  const url = new URL(req.url);
  const rota = url.pathname;
  const ip = ipDe(req, srv);

  if (rota === "/health") return new Response("ok");

  if (!rota.startsWith("/api/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return erro("método não permitido", 405);
    return estatico(rota);
  }

  // ----- administrador -----
  if (rota.startsWith("/api/admin/")) {
    if (contar("admin-falhas:" + ip, 600_000) >= 8) return erro("Demasiadas tentativas. Espera alguns minutos.", 429);
    const t = req.headers.get("x-admin-token") ?? "";
    if (!ADMIN_TOKEN || !t || !igual(t, ADMIN_TOKEN)) {
      registar("admin-falhas:" + ip);
      return erro("Palavra-passe errada.", 403);
    }
    return admin(req, rota, url);
  }

  // ----- entregador: registo e painel -----
  if (rota === "/api/couriers" && req.method === "POST") {
    if (!permitir("registo:" + ip, 5, 3_600_000)) return erro("Demasiados registos. Tenta mais tarde.", 429);
    if (couriers.size >= MAX_ENTREGADORES) return erro("Registos temporariamente fechados.", 503);
    let f: FormData;
    try { f = await req.formData(); } catch { return erro("Formulário inválido."); }
    const nome = txt(f.get("nome"), 60);
    const telefone = txt(f.get("telefone"), 9);
    const doc = f.get("documento"), selfie = f.get("selfie");
    if (nome.length < 3) return erro("Escreve o nome completo.");
    if (!/^9\d{8}$/.test(telefone)) return erro("O telemóvel deve ter 9 dígitos e começar por 9.");
    if (!(doc instanceof File) || !(selfie instanceof File)) return erro("Faltam o documento e a selfie.");
    if (doc.size > MAX_FICHEIRO || selfie.size > MAX_FICHEIRO) return erro("Ficheiro demasiado grande (máximo 5 MB).", 413);
    for (const c of couriers.values()) if (c.telefone === telefone) return erro("Já existe um registo com este telemóvel.", 409);
    const d = await guardarImagem(doc, "doc"), s = await guardarImagem(selfie, "selfie");
    if (!d || !s) return erro("Envia fotografias em JPG, PNG ou WebP.");
    const c: Courier = { id: crypto.randomUUID(), nome, telefone, doc: d, selfie: s, kyc: "pendente", criadoEm: Date.now() };
    couriers.set(c.id, c);
    return json({ id: c.id });
  }

  if (rota === "/api/courier/orders" && req.method === "GET") {
    const c = couriers.get(req.headers.get("x-courier-id") ?? "");
    if (!c) return erro("Entregador não encontrado.", 404);
    const sm = statsMap();
    const verificado = c.kyc === "aprovado";
    const todos = [...orders.values()].sort((a, b) => b.criadoEm - a.criadoEm);
    return json({
      entregador: { id: c.id, nome: c.nome, kyc: c.kyc, motivo: c.motivo ?? null, stats: sm.get(c.id) ?? vazio() },
      abertos: todos.filter((o) => o.status === "aberto").slice(0, 50).map((o) => vistaEntregador(o, verificado)),
      minhas: todos.filter((o) => o.courierId === c.id && (o.status === "aceito" || o.status === "recolhida")).map((o) => vistaEntregador(o, true, true)),
      historico: todos.filter((o) => o.courierId === c.id && o.status === "entregue").slice(0, 20).map((o) => vistaEntregador(o, true)),
    });
  }

  // ----- pedidos -----
  if (rota === "/api/orders" && req.method === "POST") {
    if (!permitir("pedido:" + ip, 10, 600_000)) return erro("Demasiados pedidos seguidos. Espera um pouco.", 429);
    const b = await corpo(req);
    const descricao = txt(b.descricao, 80);
    const cn = txt(b.cliente && b.cliente.nome, 40), ct = txt(b.cliente && b.cliente.telefone, 9);
    if (cn.length < 2 || !/^9\d{8}$/.test(ct)) return erro("Faz o cadastro com o teu nome e telemóvel (9 dígitos).");
    const origem = ponto(b.origem), destino = ponto(b.destino);
    if (!descricao) return erro("Descreve a encomenda.");
    if (!origem) return erro("Origem inválida. Escolhe um ponto em Luanda.");
    if (!destino) return erro("Destino inválido. Escolhe um ponto em Luanda.");
    const direta = haversine(origem, destino);
    if (direta < 0.05) return erro("A origem e o destino são o mesmo sítio.");
    const distanciaKm = Math.min(80, Math.max(arred1(num(b.distanciaKm) || 0), arred1(direta)));
    const duracaoMin = Math.min(300, Math.max(1, Math.round(num(b.duracaoMin) || distanciaKm * 3)));
    const preco = Math.round(num(b.preco));
    if (!(preco >= 500 && preco <= 1_000_000)) return erro("O preço deve estar entre 500 e 1 000 000 Kz.");
    const o: Order = {
      id: crypto.randomUUID(), token: crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", ""),
      pin: String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000)),
      cliente: { nome: cn, telefone: ct },
      descricao, origem, destino, distanciaKm, duracaoMin, preco,
      status: "aberto", pago: false, criadoEm: Date.now(),
    };
    orders.set(o.id, o);
    podar();
    return json({ token: o.token, pedido: vistaCliente(o, statsMap()) });
  }

  if (rota === "/api/orders/mine" && req.method === "POST") {
    const b = await corpo(req);
    const lista = Array.isArray(b.pedidos) ? b.pedidos.slice(0, 50) : [];
    const sm = statsMap();
    const saida = [];
    for (const p of lista) {
      const o = orders.get(String(p && p.id));
      if (o && typeof p.token === "string" && igual(p.token, o.token)) saida.push(vistaCliente(o, sm));
    }
    return json({ pedidos: saida });
  }

  const m = rota.match(/^\/api\/orders\/([^/]+)\/(cancel|pay|rate|accept|pickup|deliver)$/);
  if (m && req.method === "POST") {
    const o = orders.get(m[1]);
    if (!o) return erro("Pedido não encontrado.", 404);
    const b = await corpo(req);
    const acao = m[2];

    if (acao === "cancel" || acao === "pay" || acao === "rate") {
      if (typeof b.token !== "string" || !igual(b.token, o.token)) return erro("Sem permissão.", 403);
      if (acao === "cancel") {
        if (o.status !== "aberto") return erro("Só podes cancelar pedidos que ainda não foram aceites.", 409);
        o.status = "cancelado";
        emitir(srv, o);
        return json({ pedido: vistaCliente(o, statsMap()) });
      }
      if (acao === "pay") {
        if (o.status === "entregue" || o.status === "cancelado") return erro("Este pedido já terminou.", 409);
        if (o.pago) return erro("Este pedido já está pago.", 409);
        const metodo = String(b.metodo ?? "");
        if (!METODOS.includes(metodo)) return erro("Método de pagamento inválido.");
        o.metodo = metodo;
        // MODO DE TESTE: nenhum valor é cobrado. A ligação ao gateway entra aqui.
        if (metodo !== "dinheiro") { o.pago = true; o.referencia = "TESTE-" + String(Date.now()).slice(-6); }
        return json({ pedido: vistaCliente(o, statsMap()), referencia: o.referencia ?? null });
      }
      if (o.status !== "entregue") return erro("Só podes avaliar depois da entrega.", 409);
      if (o.avaliacao) return erro("Já avaliaste esta entrega.", 409);
      const estrelas = Number(b.estrelas);
      if (!Number.isInteger(estrelas) || estrelas < 1 || estrelas > 5) return erro("A nota deve ser de 1 a 5.");
      o.avaliacao = { estrelas, comentario: txt(b.comentario, 200), em: Date.now() };
      return json({ pedido: vistaCliente(o, statsMap()) });
    }

    // ações do entregador
    const c = couriers.get(String(b.courierId ?? ""));
    if (!c) return erro("Entregador não encontrado.", 404);
    if (acao === "accept") {
      if (c.kyc === "pendente") return erro("A tua verificação ainda não foi aprovada.", 403);
      if (c.kyc !== "aprovado") return erro("A tua conta não está ativa.", 403);
      if (o.status !== "aberto") return erro("Este pedido já foi aceite ou cancelado.", 409);
      if ((statsMap().get(c.id) ?? vazio()).ativas >= MAX_ATIVAS) return erro(`Só podes ter ${MAX_ATIVAS} entregas ao mesmo tempo.`, 409);
      o.status = "aceito"; o.courierId = c.id; o.aceiteEm = Date.now();
      emitir(srv, o);
      return json({ ok: true });
    }
    if (o.courierId !== c.id) return erro("Este pedido não é teu.", 403);
    if (acao === "pickup") {
      if (o.status !== "aceito") return erro("Estado inválido para recolher.", 409);
      o.status = "recolhida"; o.recolhidaEm = Date.now();
      emitir(srv, o);
      return json({ ok: true });
    }
    if (o.status !== "recolhida") return erro("Recolhe a encomenda antes de entregar.", 409);
    if (contar("pin:" + o.id, 600_000) >= 5) return erro("Demasiadas tentativas. Espera 10 minutos.", 429);
    if (typeof b.pin !== "string" || !igual(b.pin.trim(), o.pin)) {
      registar("pin:" + o.id);
      return erro("PIN errado. Pede o código ao cliente.", 403);
    }
    o.status = "entregue"; o.entregueEm = Date.now();
    emitir(srv, o);
    return json({ ok: true, ganho: ganhoDe(o.preco) });
  }

  return erro("Rota não encontrada.", 404);
}

// ---------- painel de administração ----------
function admin(req: Request, rota: string, url: URL): Promise<Response> | Response {
  if (rota === "/api/admin/resumo" && req.method === "GET") return json(resumo());

  if (rota === "/api/admin/entregadores" && req.method === "GET") {
    const sm = statsMap();
    const filtro = url.searchParams.get("kyc");
    const lista = [...couriers.values()]
      .filter((c) => !filtro || c.kyc === filtro)
      .sort((a, b) => b.criadoEm - a.criadoEm)
      .map((c) => ({ ...c, stats: sm.get(c.id) ?? vazio() }));
    return json({ entregadores: lista });
  }

  const f = rota.match(/^\/api\/admin\/ficheiros\/([a-z0-9-]+\.(?:jpg|png|webp))$/);
  if (f && req.method === "GET") {
    const file = Bun.file(join(UPLOADS_DIR, f[1]));
    return file.exists().then((ok) => (ok ? new Response(file, { headers: { "cache-control": "private, no-store" } }) : erro("Ficheiro não encontrado.", 404)));
  }

  const a = rota.match(/^\/api\/admin\/entregadores\/([^/]+)\/(approve|reject|suspend|reactivate|review)$/);
  if (a && req.method === "POST") {
    return corpo(req).then((b) => {
      const c = couriers.get(a[1]);
      if (!c) return erro("Entregador não encontrado.", 404);
      const motivo = txt(b.motivo, 120);
      const acao = a[2];
      const mudar = (de: Kyc[], para: Kyc, exigeMotivo: boolean) => {
        if (!de.includes(c.kyc)) return erro(`Não é possível fazer isto a um entregador "${c.kyc}".`, 409);
        if (exigeMotivo && !motivo) return erro("Escolhe ou escreve um motivo.");
        c.kyc = para; c.motivo = exigeMotivo ? motivo : undefined; c.revistoEm = Date.now();
        registoAdmin.unshift({ em: Date.now(), acao, entregador: c.nome, motivo: motivo || undefined });
        registoAdmin.length = Math.min(registoAdmin.length, 100);
        return json({ ok: true, kyc: c.kyc });
      };
      if (acao === "approve") return mudar(["pendente"], "aprovado", false);
      if (acao === "reject") return mudar(["pendente"], "rejeitado", true);
      if (acao === "suspend") return mudar(["aprovado"], "suspenso", true);
      if (acao === "reactivate") return mudar(["suspenso"], "aprovado", false);
      return mudar(["rejeitado"], "pendente", false);
    });
  }

  if (rota === "/api/admin/pedidos" && req.method === "GET") {
    const filtro = url.searchParams.get("status");
    const lista = [...orders.values()]
      .filter((o) => !filtro || o.status === filtro)
      .sort((a, b) => b.criadoEm - a.criadoEm)
      .slice(0, 200)
      .map(vistaAdminOrder);
    return json({ pedidos: lista });
  }

  if (rota === "/api/admin/registo" && req.method === "GET") return json({ registo: registoAdmin });
  return erro("Rota não encontrada.", 404);
}

console.log("Entregas Luanda a correr na porta " + server.port + (ADMIN_TOKEN ? "" : " (ADMIN_TOKEN não definido: o painel admin está bloqueado)"));
