type Order = {
  id: string; descricao: string; origem: string; destino: string;
  preco: number; status: "aberto" | "aceito" | "entregue";
  courierId?: string; lat?: number; lng?: number;
};
type Courier = {
  id: string; nome: string; telefone: string; docPath: string; selfiePath: string;
  kyc: "pendente" | "aprovado" | "rejeitado";
};

const orders = new Map<string, Order>();
const couriers = new Map<string, Courier>();
const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? "";
const MAX_FICHEIRO = 5 * 1024 * 1024;

const pub = (o: Order) => { const { courierId, ...resto } = o; return resto; };
const isAdmin = (req: Request, url: URL) => {
  const t = req.headers.get("x-admin-token") ?? url.searchParams.get("t");
  return ADMIN_TOKEN !== "" && t === ADMIN_TOKEN;
};

async function guardar(f: File, prefixo: string) {
  const ext = (f.name.split(".").pop() ?? "jpg").replace(/[^a-z0-9]/gi, "").slice(0, 5) || "jpg";
  const path = `uploads/${prefixo}-${crypto.randomUUID()}.${ext}`;
  await Bun.write(path, f);
  return path;
}

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  async fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname.includes("..")) return new Response("inválido", { status: 400 });

    if (url.pathname === "/ws") {
      if (srv.upgrade(req)) return;
      return new Response("upgrade falhou", { status: 400 });
    }

    // ---- KYC do entregador ----
    if (url.pathname === "/api/couriers" && req.method === "POST") {
      const f = await req.formData();
      const doc = f.get("documento"), selfie = f.get("selfie");
      const nome = String(f.get("nome") ?? "").trim();
      const telefone = String(f.get("telefone") ?? "").trim();
      if (!nome || !/^9\d{8}$/.test(telefone))
        return new Response("nome ou telefone inválido", { status: 400 });
      if (!(doc instanceof File) || !(selfie instanceof File))
        return new Response("faltam ficheiros", { status: 400 });
      if (doc.size > MAX_FICHEIRO || selfie.size > MAX_FICHEIRO)
        return new Response("ficheiro demasiado grande", { status: 413 });
      const c: Courier = {
        id: crypto.randomUUID(), nome, telefone,
        docPath: await guardar(doc, "doc"), selfiePath: await guardar(selfie, "selfie"),
        kyc: "pendente",
      };
      couriers.set(c.id, c);
      return Response.json({ id: c.id, nome: c.nome, kyc: c.kyc });
    }
    const cm = url.pathname.match(/^\/api\/couriers\/([^/]+)$/);
    if (cm && req.method === "GET") {
      const c = couriers.get(cm[1]);
      return c ? Response.json({ id: c.id, nome: c.nome, kyc: c.kyc })
               : new Response("não existe", { status: 404 });
    }

    // ---- Administrador ----
    if (url.pathname.startsWith("/api/admin/") || url.pathname.startsWith("/uploads/")) {
      if (!isAdmin(req, url)) return new Response("proibido", { status: 403 });
      if (url.pathname.startsWith("/uploads/")) return new Response(Bun.file(url.pathname.slice(1)));
      if (url.pathname === "/api/admin/couriers")
        return Response.json([...couriers.values()].filter(c => c.kyc === "pendente")
          .map(({ id, nome, telefone, docPath, selfiePath }) => ({ id, nome, telefone, docPath, selfiePath })));
      const am = url.pathname.match(/^\/api\/admin\/couriers\/([^/]+)\/(approve|reject)$/);
      if (am && req.method === "POST") {
        const c = couriers.get(am[1]);
        if (!c) return new Response("não existe", { status: 404 });
        c.kyc = am[2] === "approve" ? "aprovado" : "rejeitado";
        return Response.json({ id: c.id, kyc: c.kyc });
      }
      return new Response("404", { status: 404 });
    }

    // ---- Pedidos ----
    if (url.pathname === "/api/orders" && req.method === "GET")
      return Response.json([...orders.values()].map(pub));
    if (url.pathname === "/api/orders" && req.method === "POST") {
      const b = await req.json();
      const o: Order = { id: crypto.randomUUID(), descricao: b.descricao,
        origem: b.origem, destino: b.destino, preco: Number(b.preco), status: "aberto" };
      orders.set(o.id, o);
      return Response.json(pub(o));
    }
    const m = url.pathname.match(/^\/api\/orders\/([^/]+)\/(accept|deliver)$/);
    if (m && req.method === "POST") {
      const o = orders.get(m[1]);
      if (!o) return new Response("não existe", { status: 404 });
      const b = await req.json().catch(() => ({}));
      if (m[2] === "accept") {
        const c = couriers.get(b.courierId);
        if (!c || c.kyc !== "aprovado") return new Response("KYC não aprovado", { status: 403 });
        if (o.status !== "aberto") return new Response("já aceite", { status: 409 });
        o.status = "aceito"; o.courierId = c.id;
      } else {
        if (!o.courierId || o.courierId !== b.courierId) return new Response("proibido", { status: 403 });
        o.status = "entregue";
      }
      srv.publish(o.id, JSON.stringify(pub(o)));
      return Response.json(pub(o));
    }

    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = Bun.file("public" + path);
    if (await file.exists()) return new Response(file);
    return new Response("404", { status: 404 });
  },
  websocket: {
    message(ws, msg) {
      const d = JSON.parse(String(msg));
      const o = orders.get(d.id);
      if (!o) return;
      if (d.type === "watch") { ws.subscribe(d.id); ws.send(JSON.stringify(pub(o))); }
      if (d.type === "pos" && o.status === "aceito" && o.courierId === d.courierId) {
        o.lat = d.lat; o.lng = d.lng;
        server.publish(o.id, JSON.stringify(pub(o)));
      }
    },
  },
});
console.log("A correr na porta " + server.port);
