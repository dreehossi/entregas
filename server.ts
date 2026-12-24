// Entregas Luanda - servidor MVP (Bun nativo, sem dependências).
// Os dados vivem em memória e são gravados em DATA_DIR/dados/estado.json (ver guardarEstado).
// No plano gratuito do Render o disco é apagado em cada deploy/reinício: para guardar de verdade é preciso disco ou base de dados.
import { createHash, timingSafeEqual } from "node:crypto";
import { dirname, join } from "node:path";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

// ---------- tipos ----------
type Ponto = { texto: string; lat: number; lng: number };
type Status = "aberto" | "aceito" | "recolhida" | "entregue" | "cancelado";
type Kyc = "pendente" | "aprovado" | "rejeitado" | "suspenso";
type Veiculo = "a-pe" | "bicicleta" | "moto" | "carro";
type Tamanho = "pequeno" | "medio" | "grande";
type Contacto = { nome: string; telefone: string };
type Order = {
  id: string; token: string; pin: string;
  cliente: Contacto;            // quem pede e paga o serviço (solicitante)
  recolha: Contacto;            // pessoa responsável no ponto de recolha
  destinatario: Contacto;       // quem recebe (e dá o PIN ao entregador)
  pesoKg: number; tamanho: Tamanho; obs: string;
  descricao: string; origem: Ponto; destino: Ponto;
  distanciaKm: number; duracaoMin: number; preco: number;
  status: Status; pago: boolean; metodo?: string; referencia?: string;
  reembolso?: "pendente" | "feito";   // pedido pago que foi cancelado: o valor tem de voltar ao solicitante
  courierId?: string; cLat?: number; cLng?: number; cAt?: number;
  criadoEm: number; aceiteEm?: number; recolhidaEm?: number; entregueEm?: number;
  avaliacao?: { estrelas: number; comentario: string; em: number };
};
type Courier = {
  id: string; nome: string; telefone: string; doc: string; selfie: string;
  kyc: Kyc; motivo?: string; criadoEm: number; revistoEm?: number;
  veiculo: Veiculo; online?: boolean; lat?: number; lng?: number; lAt?: number;
};
// saldo = o que a plataforma ainda deve repassar ao entregador (pode ser negativo: comissão de entregas pagas em dinheiro).
type Stats = { entregas: number; ganhos: number; avaliacoes: number; media: number | null; ativas: number; saldo: number; repassado: number; aguardaPagamento: number };
type Repasse = { id: string; courierId: string; valor: number; nota: string; em: number };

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
const DATA_DIR = process.env.DATA_DIR ?? import.meta.dir;
const UPLOADS_DIR = join(DATA_DIR, "uploads");
const ESTADO_FICHEIRO = join(DATA_DIR, "dados", "estado.json");
const VEICULOS: Veiculo[] = ["a-pe", "bicicleta", "moto", "carro"];
const TAMANHOS: Tamanho[] = ["pequeno", "medio", "grande"];
// Capacidade de cada veículo: peso máximo e tamanho máximo (índice em TAMANHOS).
const CAPACIDADE: Record<Veiculo, { kg: number; tam: number }> = {
  "a-pe": { kg: 5, tam: 0 }, bicicleta: { kg: 10, tam: 1 }, moto: { kg: 25, tam: 1 }, carro: { kg: 300, tam: 2 },
};
const RAIO_KM = 25;                 // distância máxima entre o entregador e a recolha
const LOC_VALIDA_MS = 15 * 60_000;  // a localização do entregador conta durante 15 minutos
const METODOS = ["express", "unitel", "referencia"];   // sem dinheiro: a plataforma tem de receber antes
const EXPIRA_SEM_PAGAR_MS = Number(process.env.EXPIRA_MIN ?? 30) * 60_000;                 // pedido não pago é cancelado ao fim de 30 minutos

const orders = new Map<string, Order>();
const couriers = new Map<string, Courier>();
const repasses: Repasse[] = [];
const registoAdmin: { em: number; acao: string; entregador: string; motivo?: string }[] = [];

const cabe = (o: { pesoKg: number; tamanho: Tamanho }, v: Veiculo) =>
  o.pesoKg <= CAPACIDADE[v].kg && TAMANHOS.indexOf(o.tamanho) <= CAPACIDADE[v].tam;
const veiculosPara = (o: { pesoKg: number; tamanho: Tamanho }) => VEICULOS.filter((v) => cabe(o, v));
const posFresca = (c: Courier) => c.lat !== undefined && c.lng !== undefined && c.lAt !== undefined && Date.now() - c.lAt < LOC_VALIDA_MS;

// ---------- gravação em disco ----------
let sujo = false;
const marcar = () => { sujo = true; };
function guardarEstado() {
  if (!sujo) return;
  sujo = false;
  try {
    mkdirSync(dirname(ESTADO_FICHEIRO), { recursive: true });
    const tmp = ESTADO_FICHEIRO + ".tmp";
    writeFileSync(tmp, JSON.stringify({ v: 1, orders: [...orders.values()], couriers: [...couriers.values()], registoAdmin, repasses }));
    renameSync(tmp, ESTADO_FICHEIRO);
  } catch (e) { sujo = true; console.error("Não foi possível guardar o estado", e); }
}
function carregarEstado() {
  if (!existsSync(ESTADO_FICHEIRO)) return;
  try {
    const d = JSON.parse(readFileSync(ESTADO_FICHEIRO, "utf8"));
    for (const c of d.couriers ?? []) { c.veiculo = VEICULOS.includes(c.veiculo) ? c.veiculo : "moto"; couriers.set(c.id, c); }
    for (const o of d.orders ?? []) {
      o.recolha ??= o.cliente; o.destinatario ??= o.cliente;
      o.pesoKg ??= 1; o.tamanho ??= "pequeno"; o.obs ??= "";
      orders.set(o.id, o);
    }
    for (const r of d.registoAdmin ?? []) registoAdmin.push(r);
    for (const r of d.repasses ?? []) repasses.push(r);
    console.log(`Estado carregado: ${orders.size} pedidos, ${couriers.size} entregadores.`);
  } catch (e) { console.error("Estado ilegível, a começar vazio.", e); }
}
setInterval(guardarEstado, 2000);
setInterval(() => {
  const agora = Date.now();
  for (const o of orders.values()) {
    if (o.status === "aberto" && !o.pago && agora - o.criadoEm > EXPIRA_SEM_PAGAR_MS) {
      o.status = "cancelado"; marcar();
      (globalThis as any).__srv?.publish(o.id, JSON.stringify({ type: "live", id: o.id, status: o.status, cLat: null, cLng: null, cAt: null }));
    }
  }
}, Math.min(30_000, Math.max(500, EXPIRA_SEM_PAGAR_MS / 2)));
for (const sinal of ["SIGTERM", "SIGINT"]) process.on(sinal, () => { sujo = true; guardarEstado(); process.exit(0); });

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
function contacto(v: any): Contacto | null {
  if (!v || typeof v !== "object") return null;
  const nome = txt(v.nome, 40), telefone = txt(v.telefone, 9);
  return nome.length >= 2 && /^9\d{8}$/.test(telefone) ? { nome, telefone } : null;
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
      s = vazio();
      m.set(o.courierId, s);
    }
    if (o.status === "entregue") {
      s.entregas++;
      s.ganhos += ganhoDe(o.preco);
      // Modelo financeiro: o solicitante paga à plataforma, que retém 10% e repassa 90% ao entregador.
      if (o.pago) s.saldo += ganhoDe(o.preco);                                   // a plataforma recebeu: deve 90%
      else if (o.metodo === "dinheiro") s.saldo -= o.preco - ganhoDe(o.preco);   // o entregador ficou com o dinheiro: deve os 10%
      else s.aguardaPagamento += ganhoDe(o.preco);                               // entregue mas ainda não pago
    }
    if (o.status === "aceito" || o.status === "recolhida") s.ativas++;
    if (o.avaliacao) {
      s.avaliacoes++;
      soma.set(o.courierId, (soma.get(o.courierId) ?? 0) + o.avaliacao.estrelas);
    }
  }
  for (const [id, s] of m) if (s.avaliacoes) s.media = arred1((soma.get(id) ?? 0) / s.avaliacoes);
  for (const r of repasses) {
    const s = m.get(r.courierId);
    if (s) { s.saldo -= r.valor; s.repassado += r.valor; }
  }
  return m;
}
const vazio = (): Stats => ({ entregas: 0, ganhos: 0, avaliacoes: 0, media: null, ativas: 0, saldo: 0, repassado: 0, aguardaPagamento: 0 });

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
    reembolso: o.reembolso ?? null,
    expiraEm: o.status === "aberto" && !o.pago ? o.criadoEm + EXPIRA_SEM_PAGAR_MS : null,
    pin: o.status === "entregue" || o.status === "cancelado" ? null : o.pin,
    criadoEm: o.criadoEm, aceiteEm: o.aceiteEm ?? null, recolhidaEm: o.recolhidaEm ?? null, entregueEm: o.entregueEm ?? null,
    avaliacao: o.avaliacao ?? null,
    cliente: o.cliente.nome,
    recolha: o.recolha, destinatario: o.destinatario,
    pesoKg: o.pesoKg, tamanho: o.tamanho, obs: o.obs, veiculos: veiculosPara(o),
    entregador: c ? { nome: c.nome.split(" ")[0], telefone: andamento ? c.telefone : null, media: s.media, avaliacoes: s.avaliacoes, entregas: s.entregas } : null,
    cLat: andamento ? o.cLat ?? null : null, cLng: andamento ? o.cLng ?? null : null,
  };
}

function vistaEntregador(o: Order, verificado: boolean, proprio = false, distRecolhaKm: number | null = null) {
  const oculto = { texto: "Visível depois da verificação", lat: null, lng: null };
  const andamento = o.status === "aceito" || o.status === "recolhida";
  return {
    cliente: proprio && andamento ? { nome: o.cliente.nome, telefone: o.cliente.telefone } : null,
    recolha: proprio && andamento ? o.recolha : null,
    destinatario: proprio && andamento ? o.destinatario : null,
    pesoKg: o.pesoKg, tamanho: o.tamanho, obs: verificado ? o.obs : "", veiculos: veiculosPara(o), distRecolhaKm,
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
    recolha: o.recolha.nome + " · " + o.recolha.telefone,
    destinatario: o.destinatario.nome + " · " + o.destinatario.telefone,
    pesoKg: o.pesoKg, tamanho: o.tamanho,
    distanciaKm: o.distanciaKm, preco: o.preco, comissao: o.preco - ganhoDe(o.preco),
    status: o.status, pago: o.pago, metodo: o.metodo ?? null, criadoEm: o.criadoEm,
    reembolso: o.reembolso ?? null,
    entregador: c ? c.nome : null, ganhoEntregador: ganhoDe(o.preco), avaliacao: o.avaliacao ?? null,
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
  let aReembolsar = 0;
  for (const o of lista) if (o.reembolso === "pendente") aReembolsar += o.preco;
  let aRepassar = 0, repassado = 0, aReceberDeEntregadores = 0;
  for (const s of statsMap().values()) { if (s.saldo > 0) aRepassar += s.saldo; else aReceberDeEntregadores -= s.saldo; repassado += s.repassado; }
  return {
    pedidos: { total: lista.length, ...por, emCurso: por.aceito + por.recolhida },
    entregadores: { total: couriers.size, ...ent },
    financeiro: { bruto, comissao: Math.round(bruto * COMISSAO), comissaoPercent: COMISSAO * 100, pagosOnline: online, emDinheiro: dinheiro, aRepassar, repassado, aReceberDeEntregadores, aReembolsar },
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
carregarEstado();
const server = Bun.serve({
  port: PORT,
  async fetch(req, srv) {
    if (new URL(req.url).pathname === "/ws") {
      if (srv.upgrade(req)) return undefined;
      return comSeguranca(erro("Pedido WebSocket inválido.", 400));
    }
    try {
      const r = await tratar(req, srv);
      if (req.method === "POST") marcar();
      return comSeguranca(r);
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
        const ce = couriers.get(d.courierId);
        if (ce) { ce.lat = o.cLat; ce.lng = o.cLng; ce.lAt = agora; }
        marcar();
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
    const veiculo = String(f.get("veiculo") ?? "") as Veiculo;
    if (!VEICULOS.includes(veiculo)) return erro("Escolhe o teu meio de transporte.");
    if (nome.length < 3) return erro("Escreve o nome completo.");
    if (!/^9\d{8}$/.test(telefone)) return erro("O telemóvel deve ter 9 dígitos e começar por 9.");
    if (!(doc instanceof File) || !(selfie instanceof File)) return erro("Faltam o documento e a selfie.");
    if (doc.size > MAX_FICHEIRO || selfie.size > MAX_FICHEIRO) return erro("Ficheiro demasiado grande (máximo 5 MB).", 413);
    for (const c of couriers.values()) if (c.telefone === telefone) return erro("Já existe um registo com este telemóvel.", 409);
    const d = await guardarImagem(doc, "doc"), s = await guardarImagem(selfie, "selfie");
    if (!d || !s) return erro("Envia fotografias em JPG, PNG ou WebP.");
    const c: Courier = { id: crypto.randomUUID(), nome, telefone, doc: d, selfie: s, kyc: "pendente", criadoEm: Date.now(), veiculo, online: true };
    couriers.set(c.id, c);
    return json({ id: c.id });
  }

  if (rota === "/api/courier/orders" && req.method === "GET") {
    const c = couriers.get(req.headers.get("x-courier-id") ?? "");
    if (!c) return erro("Entregador não encontrado.", 404);
    const sm = statsMap();
    const verificado = c.kyc === "aprovado";
    const todos = [...orders.values()].sort((a, b) => b.criadoEm - a.criadoEm);
    const online = c.online !== false, fresca = posFresca(c);
    // Pedidos compatíveis: o veículo tem de caber a encomenda e a recolha tem de estar perto da posição atual.
    let ocultos = 0, longe = 0;
    const compat: { o: Order; d: number | null }[] = [];
    if (online) {
      for (const o of todos) {
        if (o.status !== "aberto" || !o.pago) continue;   // só chegam aos entregadores pedidos já pagos
        if (!cabe(o, c.veiculo)) { ocultos++; continue; }
        const d = fresca ? arred1(haversine({ lat: c.lat!, lng: c.lng! }, o.origem)) : null;
        if (d !== null && d > RAIO_KM) { longe++; continue; }
        compat.push({ o, d });
      }
      compat.sort((a, b) => (a.d !== null && b.d !== null ? a.d - b.d : 0));
    }
    return json({
      entregador: { id: c.id, nome: c.nome, kyc: c.kyc, motivo: c.motivo ?? null, stats: sm.get(c.id) ?? vazio(), veiculo: c.veiculo, online, localizacao: fresca },
      abertos: compat.slice(0, 50).map((x) => vistaEntregador(x.o, verificado, false, x.d)),
      ocultos, longe,
      minhas: todos.filter((o) => o.courierId === c.id && (o.status === "aceito" || o.status === "recolhida")).map((o) => vistaEntregador(o, true, true)),
      historico: todos.filter((o) => o.courierId === c.id && o.status === "entregue").slice(0, 20).map((o) => vistaEntregador(o, true)),
      repasses: repasses.filter((r) => r.courierId === c.id).sort((a, b) => b.em - a.em).slice(0, 20).map((r) => ({ valor: r.valor, nota: r.nota, em: r.em })),
    });
  }

  // disponibilidade e localização atual do entregador (usada para encontrar pedidos próximos)
  if (rota === "/api/courier/estado" && req.method === "POST") {
    const c = couriers.get(req.headers.get("x-courier-id") ?? "");
    if (!c) return erro("Entregador não encontrado.", 404);
    if (!permitir("estado:" + c.id, 30, 60_000)) return erro("Demasiados pedidos seguidos.", 429);
    const b = await corpo(req);
    if (typeof b.online === "boolean") c.online = b.online;
    const lat = num(b.lat), lng = num(b.lng);
    if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) { c.lat = Math.round(lat * 1e6) / 1e6; c.lng = Math.round(lng * 1e6) / 1e6; c.lAt = Date.now(); }
    return json({ ok: true, online: c.online !== false });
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
    const dest = contacto(b.destinatario);
    if (!dest) return erro("Indica o nome e o telemóvel (9 dígitos) de quem recebe a encomenda.");
    let recolha: Contacto = { nome: cn, telefone: ct };   // sem contacto próprio, o entregador fala com o solicitante
    if (b.recolha && (b.recolha.nome || b.recolha.telefone)) {
      const r = contacto(b.recolha);
      if (!r) return erro("O contacto na recolha precisa de nome e telemóvel com 9 dígitos.");
      recolha = r;
    }
    const pesoKg = b.pesoKg === undefined || b.pesoKg === null || b.pesoKg === "" ? 1 : Number(b.pesoKg);
    if (!(pesoKg > 0 && pesoKg <= CAPACIDADE.carro.kg)) return erro(`O peso deve estar entre 0,1 e ${CAPACIDADE.carro.kg} kg.`);
    const tamanho = (b.tamanho ?? "pequeno") as Tamanho;
    if (!TAMANHOS.includes(tamanho)) return erro("Tamanho inválido.");
    const obs = txt(b.obs, 200);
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
      cliente: { nome: cn, telefone: ct }, recolha, destinatario: dest, pesoKg: Math.round(pesoKg * 10) / 10, tamanho, obs,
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
        if (o.pago) o.reembolso = "pendente";
        emitir(srv, o);
        return json({ pedido: vistaCliente(o, statsMap()) });
      }
      if (acao === "pay") {
        if (o.status !== "aberto") return erro("Este pedido já não pode ser pago.", 409);
        if (o.pago) return erro("Este pedido já está pago.", 409);
        const metodo = String(b.metodo ?? "");
        if (!METODOS.includes(metodo)) return erro("Método de pagamento inválido.");
        o.metodo = metodo;
        // MODO DE TESTE: nenhum valor é cobrado. A ligação ao gateway entra aqui.
        o.pago = true; o.referencia = "TESTE-" + String(Date.now()).slice(-6);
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
      if (!o.pago) return erro("Este pedido ainda não foi pago.", 409);
      if (!cabe(o, c.veiculo)) return erro("Esta encomenda é demasiado grande ou pesada para o teu meio de transporte.", 409);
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
      return erro("PIN errado. Pede o código ao destinatário.", 403);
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

  // ----- repasses (manuais): a plataforma paga 90% ao entregador e regista aqui -----
  if (rota === "/api/admin/repasses" && req.method === "GET") {
    const sm = statsMap();
    const pendentes = [...couriers.values()]
      .map((c) => ({ id: c.id, nome: c.nome, telefone: c.telefone, kyc: c.kyc, s: sm.get(c.id) ?? vazio() }))
      .filter((x) => x.s.saldo !== 0 || x.s.aguardaPagamento > 0)
      .map((x) => ({ id: x.id, nome: x.nome, telefone: x.telefone, kyc: x.kyc, saldo: x.s.saldo, repassado: x.s.repassado, entregas: x.s.entregas, aguardaPagamento: x.s.aguardaPagamento }))
      .sort((a, b) => b.saldo - a.saldo);
    const historico = [...repasses].sort((a, b) => b.em - a.em).slice(0, 100)
      .map((r) => ({ ...r, entregador: couriers.get(r.courierId)?.nome ?? "?" }));
    return json({ pendentes, historico });
  }
  const rp = rota.match(/^\/api\/admin\/entregadores\/([^/]+)\/repasse$/);
  if (rp && req.method === "POST") {
    return corpo(req).then((b) => {
      const c = couriers.get(rp[1]);
      if (!c) return erro("Entregador não encontrado.", 404);
      const saldo = (statsMap().get(c.id) ?? vazio()).saldo;
      const valor = Math.round(num(b.valor));
      if (!(valor >= 1)) return erro("Indica o valor do repasse em Kz.");
      if (valor > saldo) return erro(`O valor é maior do que o saldo a repassar (${saldo} Kz).`, 409);
      repasses.push({ id: crypto.randomUUID(), courierId: c.id, valor, nota: txt(b.nota, 80), em: Date.now() });
      registoAdmin.unshift({ em: Date.now(), acao: "repasse", entregador: c.nome, motivo: valor + " Kz" });
      registoAdmin.length = Math.min(registoAdmin.length, 100);
      return json({ ok: true, saldo: saldo - valor });
    });
  }

  const rb = rota.match(/^\/api\/admin\/pedidos\/([^/]+)\/reembolsado$/);
  if (rb && req.method === "POST") {
    const o = orders.get(rb[1]);
    if (!o) return erro("Pedido não encontrado.", 404);
    if (o.reembolso !== "pendente") return erro("Este pedido não tem reembolso pendente.", 409);
    o.reembolso = "feito";
    registoAdmin.unshift({ em: Date.now(), acao: "reembolso", entregador: o.cliente.nome, motivo: o.preco + " Kz" });
    registoAdmin.length = Math.min(registoAdmin.length, 100);
    return json({ ok: true });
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

(globalThis as any).__srv = server;
console.log("Entregas Luanda a correr na porta " + server.port + (ADMIN_TOKEN ? "" : " (ADMIN_TOKEN não definido: o painel admin está bloqueado)"));
