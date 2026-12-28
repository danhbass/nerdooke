import { $, api } from "/js/comum.js";

const volta = (() => { // só caminhos deste site; sem nada, a versão nova
  const v = new URLSearchParams(location.search).get("volta") || "/";
  return /^\/(?!\/)[a-z0-9/-]*$/i.test(v) ? v : "/"; // "//algo" levaria para outro site
})();

api("/api/eu").then((d) => { if (d.admin) location.replace(volta); }).catch(() => {});

$("#form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("#erro").textContent = "";
  $("#entrar").disabled = true;
  try {
    await api("/api/login", { corpo: { email: $("#email").value, senha: $("#senha").value } });
    if (volta === "/" && !matchMedia("(pointer: coarse)").matches) { // no computador (não no celular), o palco já abre na janela dele (a da TV)
      const w = window.open("/?palco=1", "videoke-palco", "popup,width=1280,height=720");
      if (!w) sessionStorage.setItem("palcoBloqueado", "1"); // o controle avisa como permitir
    }
    location.replace(volta);
  } catch (e) {
    $("#erro").textContent = e.message;
    $("#senha").select();
  } finally {
    $("#entrar").disabled = false;
  }
});
