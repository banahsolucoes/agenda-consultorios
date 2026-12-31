# Curso Voz Exponencial: formulário do site e página de obrigado

Fluxo: ARCHITECTURE.md §18. Dois blocos para widgets **HTML** do Elementor em
pamelarachid.com.br. Os scripts levam `nowprocket` para o WP Rocket não
atrasá-los.

## 1. Formulário (página de vendas, dentro de `<div id="inscricao">`)

Pede nome, e-mail e WhatsApp, manda a origem (UTM) e leva a pessoa ao
checkout da InfinitePay já preenchido. Dispara `InitiateCheckout` no pixel.

```html
<!-- Formulário de compra do Voz Exponencial (InfinitePay). Vai dentro de <div id="inscricao">, no lugar do botão do cartão da oferta.
     Sem CSS global. O script tem "nowprocket" para o WP Rocket não atrasá-lo. Sem o script, o form não envia nada pela URL (method="post"). -->
<form id="vx-compra" method="post" action="#" novalidate>
  <label for="vx-nome">Nome completo</label>
  <input id="vx-nome" name="nome" type="text" autocomplete="name" required maxlength="120">
  <label for="vx-email">E-mail (é onde chega o acesso)</label>
  <input id="vx-email" name="email" type="email" autocomplete="email" required maxlength="200">
  <label for="vx-whatsapp">WhatsApp com DDD</label>
  <input id="vx-whatsapp" name="whatsapp" type="tel" autocomplete="tel" inputmode="tel" required placeholder="11 99999-9999" maxlength="25">
  <input type="hidden" name="utm_source">
  <input type="hidden" name="utm_medium">
  <input type="hidden" name="utm_campaign">
  <input type="hidden" name="utm_term">
  <input type="hidden" name="utm_content">
  <button type="submit" class="fe-btn claro">Quero minha vaga</button>
  <p id="vx-erro" role="alert" aria-live="polite"></p>
</form>
<script nowprocket>
(function () {
  var API = 'https://banahdigital.vercel.app/api/curso/checkout';
  var form = document.getElementById('vx-compra');
  if (!form || form.dataset.vxPronto) return;
  form.dataset.vxPronto = '1';
  var botao = form.querySelector('button[type="submit"]');
  var erro = document.getElementById('vx-erro');
  var textoBotao = botao.textContent;
  var CAMPOS_UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (botao.disabled) return;
    var dados = {};
    new FormData(form).forEach(function (v, k) { dados[k] = String(v).trim(); });
    // Origem: campos ocultos (a página preenche) ou window.VOZEXP_ORIGEM.
    var origem = window.VOZEXP_ORIGEM || {};
    CAMPOS_UTM.forEach(function (k) { if (!dados[k] && origem[k]) dados[k] = String(origem[k]); });

    if (dados.nome.length < 2) return mostrar('Informe seu nome.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dados.email)) return mostrar('Informe um e-mail válido.');
    if (dados.whatsapp.replace(/\D/g, '').length < 10) return mostrar('Informe seu WhatsApp com DDD.');

    botao.disabled = true;
    botao.textContent = 'Abrindo o pagamento...';
    mostrar('');
    fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res && res.ok && res.url) {
          try { if (window.fbq) window.fbq('track', 'InitiateCheckout', { value: res.valor, currency: 'BRL', content_name: 'Curso Voz Exponencial' }); } catch (e) {}
          setTimeout(function () { window.location.href = res.url; }, 150);
          return;
        }
        falhou((res && res.erro) || 'Não foi possível abrir o pagamento. Tente de novo.');
      })
      .catch(function () { falhou('Erro de conexão. Confira sua internet e tente de novo.'); });
  });

  function mostrar(t) { erro.textContent = t; }
  function falhou(t) { mostrar(t); botao.disabled = false; botao.textContent = textoBotao; }
})();
</script>

```

## 2. Página de obrigado (`/obrigado-voz-exponencial/`)

A InfinitePay volta para ela com `order_nsu`, `slug`, `transaction_nsu` e
`capture_method`. O script confere o pagamento em `GET /api/curso/pedido` e só
então dispara `Purchase` (valor do curso, `eventID` = pedido, uma vez por
pedido no navegador).

```html
<!-- Página de obrigado do Voz Exponencial: https://pamelarachid.com.br/obrigado-voz-exponencial/
     (página nova no WordPress, um widget HTML com este bloco). A InfinitePay volta para cá depois do pagamento,
     com order_nsu, slug e transaction_nsu na URL. O script confere o pagamento no sistema e só então dispara
     o evento Purchase do pixel (uma vez por pedido). "nowprocket" para o WP Rocket não atrasar o script. -->
<div id="vx-obrigado" style="max-width:560px;margin:40px auto;padding:0 16px;text-align:center">
  <h1 id="vx-titulo">Estamos confirmando seu pagamento...</h1>
  <p id="vx-texto">Isso leva alguns segundos. Não feche esta página.</p>
</div>
<script nowprocket>
(function () {
  var API = 'https://banahdigital.vercel.app/api/curso/pedido';
  // Os dois pixels do site: 421312914255371 (Pixel Cat) e 768225532683781 (PixelYourSite).
  var PIXELS = ['421312914255371', '768225532683781'];
  var q = new URLSearchParams(window.location.search);
  var pedido = q.get('order_nsu');
  var titulo = document.getElementById('vx-titulo');
  var texto = document.getElementById('vx-texto');
  var tentativas = 0;

  // Pixel: o do site carrega atrasado (WP Rocket). Se ainda não existe, carrega os mesmos pixels agora.
  if (!window.fbq) {
    !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
    n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
    n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
    t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
    document,'script','https://connect.facebook.net/en_US/fbevents.js');
    PIXELS.forEach(function (id) { fbq('init', id); });
    fbq('track', 'PageView');
  }

  if (!pedido) { mostrarPago(false); return; }
  conferir();

  function conferir() {
    tentativas++;
    var url = API + '?' + ['order_nsu', 'slug', 'transaction_nsu', 'capture_method']
      .map(function (k) { return k + '=' + encodeURIComponent(q.get(k) || ''); }).join('&');
    fetch(url).then(function (r) { return r.json(); }).then(function (res) {
      if (res && res.pago) return confirmado(res);
      if (tentativas < 8) return setTimeout(conferir, 4000);
      mostrarPago(false);
    }).catch(function () {
      if (tentativas < 8) return setTimeout(conferir, 4000);
      mostrarPago(false);
    });
  }

  function confirmado(res) {
    var chave = 'vx_purchase_' + res.pedido;
    try {
      if (!localStorage.getItem(chave)) {
        fbq('track', 'Purchase', { value: res.valor, currency: res.moeda || 'BRL', content_name: 'Curso Voz Exponencial' }, { eventID: res.pedido });
        localStorage.setItem(chave, '1');
      }
    } catch (e) {}
    mostrarPago(true);
  }

  function mostrarPago(ok) {
    if (ok) {
      titulo.textContent = 'Pagamento confirmado! 🎉';
      texto.textContent = 'Boas-vindas ao Voz Exponencial! Você vai receber uma mensagem no WhatsApp agora, e o acesso ao curso chega no seu e-mail. Qualquer dúvida, é só responder a mensagem.';
    } else {
      titulo.textContent = 'Recebemos seu pedido';
      texto.textContent = 'Assim que o pagamento for confirmado, você recebe uma mensagem no WhatsApp e o acesso ao curso chega no seu e-mail.';
    }
  }
})();
</script>
```
