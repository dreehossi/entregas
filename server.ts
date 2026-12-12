type Order = {
  id: string; descricao: string; origem: string; destino: string;
  preco: number; status: "aberto" | "aceito" | "entregue";
  lat?: number; lng?: number;
};
const orders = new Map<string, Order>();

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  async fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      if (srv.upgrade(req)) return;
      return new Response("upgrade falhou", { status: 400 });
    }
    if (url.pathname === "/api/orders" && req.method === "GET")
      return Response.json([...orders.values()]);
    if (url.pathname === "/api/orders" && req.method === "POST") {
      const b = await req.json();
      const o: Order = { id: crypto.randomUUID(), descricao: b.descricao,
        origem: b.origem, destino: b.destino, preco: Number(b.preco), status: "aberto" };
      orders.set(o.id, o);
      return Response.json(o);
    }
    const m = url.pathname.match(/^\/api\/orders\/([^/]+)\/(accept|deliver)$/);
    if (m && req.method === "POST") {
      const o = orders.get(m[1]);
      if (!o) return new Response("não existe", { status: 404 });
      o.status = m[2] === "accept" ? "aceito" : "entregue";
      srv.publish(o.id, JSON.stringify(o));
      return Response.json(o);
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
      if (d.type === "watch") { ws.subscribe(d.id); ws.send(JSON.stringify(o)); }
      if (d.type === "pos") {
        o.lat = d.lat; o.lng = d.lng;
        server.publish(o.id, JSON.stringify(o));
      }
    },
  },
});
console.log("A correr na porta " + server.port);
