import { $, api } from "/js/comum.js";

const volta = (() => { // só caminhos deste site
  const v = new URLSearchParams(location.search).get("volta") || "/palco";
  return /^\/(?!\/)[a-z0-9/-]*$/i.test(v) ? v : "/palco"; // "//algo" levaria para outro site
})();

api("/api/eu").then((d) => { if (d.admin) location.replace(volta); }).catch(() => {});

$("#form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("#erro").textContent = "";
  $("#entrar").disabled = true;
  try {
    await api("/api/login", { corpo: { email: $("#email").value, senha: $("#senha").value } });
    location.replace(volta);
  } catch (e) {
    $("#erro").textContent = e.message;
    $("#senha").select();
  } finally {
    $("#entrar").disabled = false;
  }
});
