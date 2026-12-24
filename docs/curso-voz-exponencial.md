# Curso Voz Exponencial: formulário do site

Cole este bloco num widget **HTML** do Elementor, na página Voz Exponencial do
pamelarachid.com.br, onde fica o botão de compra. Ele pede nome, e-mail e
WhatsApp e leva a pessoa ao checkout da InfinitePay já preenchido. Detalhes do
fluxo: ARCHITECTURE.md §18.

```html
<form id="ve-compra" style="display:grid;gap:12px;max-width:440px;margin:0 auto">
  <input name="nome" placeholder="Seu nome completo" required style="padding:12px;border:1px solid #ccc;border-radius:8px">
  <input name="email" type="email" placeholder="Seu melhor e-mail" required style="padding:12px;border:1px solid #ccc;border-radius:8px">
  <input name="whatsapp" type="tel" placeholder="WhatsApp com DDD" required style="padding:12px;border:1px solid #ccc;border-radius:8px">
  <button type="submit" style="padding:14px;border:0;border-radius:8px;background:#28a745;color:#fff;font-weight:700;font-size:16px;cursor:pointer">Quero minha vaga</button>
  <small style="text-align:center;color:#666">Você recebe o acesso e o aviso de cada aula nova pelo WhatsApp.</small>
  <p id="ve-erro" style="color:#b00020;margin:0"></p>
</form>
<script>
document.getElementById('ve-compra').addEventListener('submit', async function (ev) {
  ev.preventDefault();
  var botao = this.querySelector('button');
  var erro = document.getElementById('ve-erro');
  botao.disabled = true;
  botao.textContent = 'Abrindo pagamento...';
  erro.textContent = '';
  try {
    var r = await fetch('https://banahdigital.vercel.app/api/curso/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(this)))
    });
    var res = await r.json();
    if (res.ok) { window.location.href = res.url; return; }
    erro.textContent = res.erro || 'Não foi possível continuar. Tente de novo.';
  } catch (e) {
    erro.textContent = 'Erro de conexão. Tente de novo.';
  }
  botao.disabled = false;
  botao.textContent = 'Quero minha vaga';
});
</script>
```
