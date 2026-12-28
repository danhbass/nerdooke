const $ = (s) => document.querySelector(s);
const volta = (() => { // só caminhos deste site
  const v = new URLSearchParams(location.search).get("volta") || "/";
  return /^\/(?!\/)[a-z0-9/-]*$/i.test(v) ? v : "/"; // "//algo" levaria para outro site
})();

fetch("/api/admin/eu").then((r) => r.json()).then((d) => { if (d.admin) location.replace(volta); }).catch(() => {});

$("#form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("#erro").textContent = "";
  $("#entrar").disabled = true;
  try {
    const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: $("#email").value, senha: $("#senha").value }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || `erro ${r.status}`);
    if (volta === "/" && !matchMedia("(pointer: coarse)").matches) { // no computador (não no celular), o palco já abre na janela dele (a da TV)
      const w = window.open("/?palco=1", "videoke-palco", "popup,width=1280,height=720");
      if (!w) sessionStorage.setItem("palcoBloqueado", "1"); // o controle avisa como permitir
    }
    location.replace(volta);
  } catch (e) {
    $("#erro").textContent = e.name === "TimeoutError" ? "O site demorou para responder. Tente de novo." : e.message;
    $("#senha").select();
  } finally {
    $("#entrar").disabled = false;
  }
});
