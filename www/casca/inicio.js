/*
 * Script de início da casca do App de Campo (spec 2026-10-16, seções 6.3 e 6.4).
 *
 * O plugin nativo o injeta com addDocumentStartJavaScript, restrito à origem do App, antes de qualquer script da
 * página (venha o HTML da rede ou do cache do service worker). É um script CLÁSSICO, sem import/export, porque é
 * assim que a WebView o executa. No Node (testes), o mesmo arquivo vira módulo CommonJS: ver o fim do arquivo.
 *
 * Regra de ouro: este script nunca pode quebrar a página. Todo erro daqui é engolido e vira {t:'erro', onde, msg}
 * para o nativo, sem valor e sem nome de chave (os nomes das chaves têm e-mail).
 *
 * Seções (o `instalar` é o ponto único de entrada e liga cada uma):
 *   1. constantes e classificação das chaves                     (Task 2)
 *   2. contexto: canal ao nativo e tratamento de erro            (Task 2)
 *   3. espelho de escrita do localStorage                        (Task 2)
 *   4. sentinela do localStorage, versões da fila e restauração  (Task 3; roda ANTES da 3)
 *   5. espelho e restauração do IndexedDB das fotos              (Task 4; depois da 3 e da 4)
 *   6. window.open: o login da Microsoft e o "Conectar Fracttal"  (Task 4)
 *   7. o voltar do Android (window.__gcCascaVoltar)               (onda final)
 *   8. o registro do aparelho para as notificações               (notificações, Task 3)
 *      e o atalho de teste dos avisos (__gcCascaTestarAvisos)     (notificações, Task 6)
 *   9. abrir a OS pelo toque na notificação (__gcCascaAbrirOS)   (notificações, Task 4)
 *  10. a chave da equipe: o registro do aparelho no Nexus         (mapa de equipe, Task 6; roda dentro da 8)
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------------------------------------------------------
  // 1. Constantes e classificação das chaves
  // ---------------------------------------------------------------------------------------------------------------

  var CHAVE_FILA = 'gc_campo_queue';
  var SENTINELA_LS = 'gc_casca_sentinela';
  var MARCA_PERDA = 'gc_casca_perda_pendente';
  var BANCO_SENTINELA = 'gc_casca';

  // Espera do lote: o trabalho e o cache são agrupados por chave neste tempo (a spec pede 300 a 500 ms). A fila não
  // espera, porque é o que o técnico não pode perder; o resto aguenta 400 ms e poupa o canal (um rascunho é regravado
  // a cada tecla).
  var ESPERA_LOTE_MS = 400;

  // A lista do que se espelha existe NESTE objeto e em mais lugar nenhum: o `classificar` só lê daqui, e o teste de
  // contrato com o site (Task 9) importa o mesmo objeto para conferir que as chaves ainda existem no campo.html.
  //   trabalho: o que não volta da rede (rascunhos, pendências, o que o técnico preencheu);
  //   cache:    o que a página baixa e precisa para trabalhar sem sinal (prioridade menor);
  //   exatas:   a chave inteira; prefixos: a chave começa com isso;
  //   excecoes: chaves que casam com um prefixo do trabalho mas NÃO são trabalho (o gc_ronda_ctx é contexto
  //             baixado da rede, enquanto gc_ronda_<e-mail>_<dia>_<usina> é a ronda que o técnico preencheu).
  // Fora das duas listas: msal.*, tokens, gc_erros_js, gc_vivo, gc_tela, preferências e contadores, e as chaves da
  // própria casca (gc_casca_*: a sentinela e a marca da perda), que nunca vão ao nativo nem voltam dele. A fila
  // (CHAVE_FILA) é a classe 'fila' e fica de fora de propósito: tem tratamento próprio (vai ao nativo na hora).
  var CLASSES = {
    trabalho: {
      exatas: [
        'gc_fech_draft', 'gc_campo_aprdia', 'gc_zl_pend', 'gc_zl_draft', 'gc_v1_os_chamado', 'gc_campo_status',
        'gc_v1_os_voltou', 'gc_fb_draft', 'gc_v1_fora_local', 'gc_v1_pt_st', 'gc_campo_geo_ini',
        'gc_campo_ident', // dado pessoal: o nativo guarda cifrado (Android Keystore)
        // A hora de cada ação do técnico por tarefa. Vai junto com o gc_campo_status: sem ela, o `reconciliar` do site
        // (o reparo do estado órfão) toma por lixo o estado local sem item na fila, e o estado restaurado some.
        'gc_campo_status_meta',
      ],
      prefixos: [
        'gc_ronda_', 'gc_apr_rasc_', 'gc_ext_rasc_',
        // v309 (28/10/2026): o rascunho do inventário do almoxarifado, a contagem feita sem sinal até o servidor aceitar
        // (o site o protege do despejo dele, no _LS_TRABALHO). Começa como o gc_inv_ do cache, e é trabalho porque o
        // `classificar` confere o trabalho antes.
        'gc_inv_rasc_',
        // App v352 (13/11/2026): o rascunho da observação e das fotos de uma OS da FAMA (o cliente Faro; a OS não existe
        // no Fracttal), até o técnico enviar (o site o protege do despejo dele, no _LS_TRABALHO).
        'gc_fama_rasc_',
      ],
      excecoes: ['gc_ronda_ctx'],
    },
    cache: {
      exatas: [
        'gc_campo_apr', 'gc_campo_aprdia_f', 'gc_v1_pt_def', 'gc_ronda_ctx', 'gc_ext_ctx', 'gc_zl_modelos',
        'gc_zl_serv', 'gc_v1_minhas_prev',
        // v357 (16/11/2026): o dia (AAAA-MM-DD) em que o App mostrou o convite para instalar o Nexus Field a quem usa o
        // navegador; perder a marca só faz o convite aparecer de novo no mesmo dia.
        'gc_nf_convite',
      ],
      prefixos: [
        'gc_subs_', 'gc_v1_almox_',
        // v309 (28/10/2026): a lista do inventário de cada usina e o catálogo (valem 12 h: é com eles que o técnico conta
        // sem sinal), que o servidor manda de novo, e a marca da contagem enviada, que só muda o cartão da Ronda.
        'gc_inv_',
        // v301 (26/10/2026): a última lista boa das OSs pausadas (vale 3 dias), que o servidor manda de novo. Sem sinal,
        // é ela que mostra as pausadas que saíram da programação.
        'gc_pausadas_',
        // A Performance da Ronda, "Minhas usinas" (11/12/2026): a última lista e a última usina que o Nexus mandou
        // (gc_perf_lista_<modo>, gc_perf_usina_<id>), com a hora delas; o Nexus manda de novo a cada abertura. Sem sinal,
        // é ela que aparece, com a hora da leitura.
        'gc_perf_',
      ],
    },
  };

  // O que o VOLTAR DO ANDROID (seção 7) usa do campo.html (v282, lido em 17/10/2026), e só daqui: o teste de contrato com
  // o site importa este objeto e exige cada nome no HTML vivo. Se o site trocar um, o voltar daquela camada só manda o
  // app para o fundo (como antes da casca tratar o voltar), sem quebrar a página.
  //   id:     as camadas e as telas das abas (sem o '#');
  //   classe: os botões que o técnico tocaria e as marcas de camada aberta ('open') e de aba ativa ('on');
  //   funcao: as funções de topo da página, que no script clássico dela são propriedades da janela;
  //   global: o `let` de topo que não vira propriedade da janela e é lido pelo nome (ver tarefaDoFechamento).
  var VOLTAR = {
    id: {
      camera: 'cam', sonda: 'sonda', esperaChamado: 'cham-wait', exigeGps: 'geo-exige', apr: 'apr-modal',
      extintores: 'ext-tela', fora: 'fora-modal', ver: 'ver-modal', fechamento: 'sheet', feedback: 'fb-sheet',
      os: 'modal', corpoDaOs: 'm-body', menu: 'user-menu', ronda: 'tela-ronda', zeladoria: 'tela-zl',
      sincronizacao: 'tela-sync', conquistas: 'tela-conquistas', acompanhamento: 'tela-acomp',
    },
    classe: {
      aberta: 'open', abaAtiva: 'on', foto: 'rd-lb', cameraVolta: 'cam-volta', extintoresVolta: 'ext-volta',
      fecharOs: 'm-close-btn', rondaVolta: 'rd-voltar', zeladoriaVolta: 'zl-volta',
    },
    funcao: {
      camera: 'camFechar', aprSalvar: '_aprRascSalvar', aprFechar: 'aprFechar', extintores: 'extFechar',
      fora: 'foraFechar', ver: 'fecharVer', fechamento: 'fecharSheet', abrirOs: 'abrirModal', feedback: 'fecharFeedback',
      os: 'fecharModal', menu: 'fecharUserMenu', aba: 'setTab',
    },
    global: { tarefaDoFechamento: 'sheetTask' },
    abaInicial: 'tarefas',
  };

  // O que o REGISTRO DO APARELHO (seção 8) usa do campo.html (v284, lido em 18/10/2026), e só daqui: o teste de
  // contrato com o site exige cada nome no HTML vivo. Se o site trocar um, o aparelho deixa de ser registrado (ou o sair
  // deixa de esquecê-lo), sem quebrar a página.
  //   funcao.bearer: a função de topo que dá o token da Microsoft da conta ativa (null sem login; não lança; o contrato
  //                  confere que ela não abre o login, porque a casca a chama sem o técnico pedir);
  //   funcao.sair:   a `async function` de topo do "Sair", que a casca embrulha para esquecer o aparelho antes (o
  //                  contrato confere que o logout da página mora só nela e que o menu a chama);
  //   global:        a `const` de topo com o endereço do servidor, que não vira propriedade da janela e é lida pelo nome
  //                  (ver enderecoDoServidor);
  //   id.app e classe.naTela: a tela do App (#s-app), que o site só põe na frente (o .on) no entrarComIdentidade, DEPOIS
  //                  de fixar a conta escolhida no MSAL. É o "logado" da casca: antes dela (a tela de login, a volta do
  //                  loginRedirect), o getTokenMW dá a conta ativa ANTERIOR (ver appNaTela).
  var PUSH = {
    funcao: { bearer: 'getTokenMW', sair: 'sair' },
    global: { middleware: 'MIDDLEWARE_URL' },
    id: { app: 's-app' },
    classe: { naTela: VOLTAR.classe.abaAtiva },
  };

  // O que a ABERTURA DA OS PELO TOQUE na notificação (seção 9) usa do campo.html (v284, lido em 18/10/2026), e só daqui: o
  // teste de contrato com o site exige cada nome no HTML vivo, com o rótulo abrir-os. Se o site trocar um, o toque na
  // emergência abre o app sem a busca (o técnico procura a OS à mão), ou a OS espera sem abrir, sem quebrar a página.
  //   funcao.buscar: a função de topo que o campo de busca chama a cada digitação (`oninput="setBusca(this.value)"`);
  //                  em script clássico ela é propriedade da janela;
  //   id.busca:      o campo de busca por OS (sem o '#');
  //   funcao.aba e aba: o setTab('tarefas') que leva à aba da busca, quando ele está noutra;
  //   id.app:        a tela do App, a mesma do registro (PUSH): fora dela (a tela de login) a OS espera;
  //   id.ronda, classe.abaAtiva e classe.rondaNumaEtapa: a Ronda numa etapa (o .rd-voltar dentro da #tela-ronda.on),
  //                  que só segura a OS com a ronda começada (abaixo). Quem o lê é a camada de cima da seção 7, a mesma
  //                  do voltar: por isso estes vêm do VOLTAR, e o nome de cada coisa do site continua num lugar só;
  //   ronda:         o critério do próprio site para "a ronda começou" (o `comecou` do rdVoltar, v284): o `let RONDA` de
  //                  topo (lido pelo nome, como o sheetTask) com a usina escolhida, uma resposta ou um disperso, e não
  //                  finalizada no servidor. O site desenha o .rd-voltar em TODA etapa, até na Chegada antes de começar,
  //                  então só o .rd-voltar seguraria a OS com a aba apenas aberta;
  //   entrada:       o fim da entrada do site (v287, lido em 19/10/2026). O entrarComIdentidade liga a tela do App ANTES
  //                  de esperar a fila (o carregarMinhasOS e o carregarDados), e o renderTudo, com a fila montada, chama
  //                  UMA vez o _telaRestaurar, que pode voltar à aba anterior ou reabrir a folha que estava aberta (o
  //                  "Você estava aqui" da página) por cima da busca. Os dois `let` de topo, lidos pelo nome: o
  //                  _telaRestaurada (true: a restauração rodou) e o pollTimer (o entrarComIdentidade só o liga depois do
  //                  await carregarDados(): a fila terminou de carregar, e com a fila vazia não há o que restaurar).
  var ABRIR_OS = {
    funcao: { buscar: 'setBusca', aba: VOLTAR.funcao.aba },
    id: { busca: 'busca-os', ronda: VOLTAR.id.ronda, app: PUSH.id.app },
    classe: { abaAtiva: VOLTAR.classe.abaAtiva, rondaNumaEtapa: VOLTAR.classe.rondaVolta },
    ronda: {
      global: 'RONDA', criterio: 'rdVoltar', comecou: 'comecou', usina: 'usina', respostas: 'respostas',
      dispersos: 'dispersos', finalizada: 'finalizadaNoServidor',
    },
    entrada: {
      restaurada: '_telaRestaurada', restaurar: '_telaRestaurar', render: 'renderTudo',
      filaCarregada: 'pollTimer', entrar: 'entrarComIdentidade', carregarFila: 'carregarDados',
    },
    aba: VOLTAR.abaInicial,
  };

  // Conjuntos para o teste de pertinência: `Array.includes` serve, mas a chave 'constructor' ou '__proto__' não pode
  // casar com nada por herança do Object, e o Set garante isso.
  function conjunto(lista) {
    var s = new Set();
    for (var i = 0; i < lista.length; i++) s.add(lista[i]);
    return s;
  }
  var EXATAS_TRABALHO = conjunto(CLASSES.trabalho.exatas);
  var EXCECOES_TRABALHO = conjunto(CLASSES.trabalho.excecoes);
  var EXATAS_CACHE = conjunto(CLASSES.cache.exatas);

  function comecaCom(chave, prefixos) {
    for (var i = 0; i < prefixos.length; i++) if (chave.indexOf(prefixos[i]) === 0) return true;
    return false;
  }

  // 'fila' | 'trabalho' | 'cache' | null (null = nunca vai ao nativo).
  function classificar(chave) {
    if (typeof chave !== 'string') return null;
    if (chave === CHAVE_FILA) return 'fila';
    if (!EXCECOES_TRABALHO.has(chave) &&
        (EXATAS_TRABALHO.has(chave) || comecaCom(chave, CLASSES.trabalho.prefixos))) return 'trabalho';
    if (EXATAS_CACHE.has(chave) || comecaCom(chave, CLASSES.cache.prefixos)) return 'cache';
    return null;
  }

  // FNV-1a de 32 bits sobre as unidades UTF-16 do texto, em 8 dígitos hex minúsculos. Não é segurança: serve para a
  // regra das versões da fila (Task 3) saber se o valor da WebView é igual a uma versão que o nativo já guardou,
  // sem trafegar o texto inteiro. UTF-16 (e não UTF-8) porque é o que o JavaScript dá de graça, nos dois lados.
  function fnv1a32(texto) {
    var h = 0x811c9dc5;
    var s = String(texto);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 2. Contexto: canal ao nativo e tratamento de erro
  // ---------------------------------------------------------------------------------------------------------------

  // O contexto é o que as seções compartilham: a janela, o retrato do nativo, o envio seguro ao canal e as listas em
  // que cada seção se registra (descarregadores: o que mandar já quando a página vai embora; prontos: o que o
  // `pronto` do `instalar` espera).
  function criarContexto(win, canal, retrato) {
    var ctx = {
      win: win,
      retrato: retrato,
      descarregadores: [],
      prontos: [],
      // Ligado pela seção 4 quando esta carga não pode espelhar: foi parada para pedir o retrato completo (perda ou
      // fila atrasada), ou é uma perda que a trava da sessão não deixou parar. Daí até a próxima carga nenhum espelho
      // liga: a página que ainda rodar está vazia ou atrasada, e espelhá-la gravaria esse estado por cima do que o
      // nativo guardou. O `instalar` também o liga quando a marca da perda está no localStorage. Toda seção que
      // espelha confere este campo.
      espelhoDesligado: false,

      // Ligado pela seção 4 quando o win.stop() não lançou: a página não roda, o nativo a recarrega com o retrato
      // completo, e a seção 5 não confere nem restaura o IndexedDB nesta carga. Se o stop lançou, a página roda até a
      // recarga, sem espelho, e a seção 5 a trata como qualquer carga sem espelho (não toca no IndexedDB).
      cargaParada: false,

      // Ligado pela seção 4 quando esta carga aplicou o retrato completo de uma perda (motivo 'perda', ou sem motivo):
      // a seção 5 devolve também o IndexedDB do nativo (o que falta na WebView), com o banco sentinela de pé ou não.
      // Esta carga espelha (o localStorage acabou de voltar do nativo), mesmo com a marca da perda ainda de pé.
      restauracaoDePerda: false,

      // Na carga da restauração da perda, a função (da seção 4) que tira a marca e grava a sentinela: a perda só termina
      // quando o localStorage E o IndexedDB voltaram (ver A MARCA DA PERDA). Quem a chama é a seção 5, no fim da
      // restauração dela (`idbCuidaDaPerda`), ou o `instalar`, quando a seção 5 nem roda nesta carga (sem IndexedDB).
      concluirPerda: null,
      idbCuidaDaPerda: false,

      // O localStorage e a memória da sessão capturados pela seção 4 (capturarLS), ou null. A seção 5 guarda ali a
      // marca da reconciliação.
      ls: null,

      // Manda uma mensagem ao nativo e diz se ela saiu. Nunca lança: se o canal falhar, avisa por `falhou` (com o
      // `motivo`, quando a seção tem um) e devolve false (a seção 4 só lembra a fila como espelhada se a mensagem saiu).
      // O canal é lido a cada chamada (não guardado), porque é o objeto que o nativo injetou e pode ser trocado.
      enviar: function (mensagem, onde, motivo) {
        try {
          canal.postMessage(JSON.stringify(mensagem));
          return true;
        } catch (e) {
          ctx.falhou(onde, e, motivo);
          return false;
        }
      },

      // Conta o erro ao nativo: só `onde` (um rótulo nosso), o `motivo` (um código de lista fechada, que o nativo leva
      // ao log; o texto, nunca) e o texto do erro, cortado. Nunca a chave nem o valor, que são dado do técnico. Se nem o
      // aviso couber no canal, não há mais nada a fazer: engole.
      falhou: function (onde, e, motivo) {
        try {
          var msg;
          try { msg = String((e && e.message) || e); } catch (_) { msg = 'erro sem texto'; }
          // Sem motivo, o campo nem vai (o JSON.stringify deixa de fora o undefined).
          canal.postMessage(JSON.stringify({ t: 'erro', onde: onde, msg: msg.slice(0, 300),
            motivo: typeof motivo === 'string' ? motivo : undefined }));
        } catch (_) { /* sem saída: o espelho jamais quebra a página */ }
      },

      // Passa a `fn` cada mensagem do nativo (o JavaScriptReplyProxy responde pelo `onmessage` do mesmo objeto, com
      // `event.data` em JSON). Ouvem a restauração das fotos (seção 5) e o registro do aparelho (seção 8), cada uma
      // pelo `t` dela; o `onmessage` é um só, e cada mensagem vai a todas, na ordem em que se registraram (sem isso, a
      // segunda a ouvir tirava a primeira). O texto que não for JSON vira um aviso sem o conteúdo: a mensagem do
      // JSON.parse cita o texto, e ele pode ter nome de chave.
      ouvirNativo: function (fn) {
        ouvintes.push(fn);
        canal.onmessage = entregarAosOuvintes;
      },
    };
    var ouvintes = [];
    function entregarAosOuvintes(evento) {
      var mensagem;
      try {
        var dado = evento && evento.data;
        mensagem = typeof dado === 'string' ? JSON.parse(dado) : dado;
      } catch (e) {
        ctx.falhou('canal', new Error('mensagem do nativo que não é JSON'));
        return;
      }
      var lista = ouvintes.slice();
      for (var i = 0; i < lista.length; i++) {
        try { lista[i](mensagem); } catch (e) { ctx.falhou('canal', e); }
      }
    }
    return ctx;
  }

  // Roda uma seção sem deixar nada escapar: se a instalação dela falhar, a página abre do mesmo jeito.
  function tentar(ctx, onde, fn) {
    try {
      fn();
    } catch (e) {
      ctx.falhou(onde, e);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 3. Espelho de escrita do localStorage (spec 6.3, item 3)
  // ---------------------------------------------------------------------------------------------------------------

  // Embrulha Storage.prototype.setItem e removeItem, e SÓ quando `this` é o localStorage real capturado no início
  // (`ls`, ver capturarLS): o sessionStorage (onde o MSAL guarda o que importa) usa o mesmo prototype e fica de fora.
  // getItem, key, length e Object.keys(localStorage) ficam intocados: o real continua completo, e as faxinas da
  // página e o MSAL continuam enxergando tudo.
  function instalarEspelhoLS(ctx, ls) {
    var win = ctx.win;
    var lsReal = ls.real;
    var proto = ls.proto;
    var setItemOriginal = ls.setItem;
    var removeItemOriginal = ls.removeItem;
    // Guardados agora, atados à janela: a página pode trocar o setTimeout depois, e chamar a função solta daria
    // "Illegal invocation" no navegador.
    var agendar = win.setTimeout.bind(win);
    var cancelar = win.clearTimeout.bind(win);

    // chave -> { classe, v }. Só gravações: uma exclusão não espera (ver aoRemover). Map mantém a ordem de chegada,
    // e gravar a mesma chave de novo só troca o valor: vence a última.
    var pendentes = new Map();
    var timer = null;

    // Manda o lote agora: primeiro o trabalho, depois o cache (se a página for morta no meio, o que não volta da
    // rede já foi). Chamado pelo temporizador, pelo visibilitychange/pagehide e pelo `descarregar` do `instalar`.
    function descarregar() {
      try {
        if (timer !== null) { cancelar(timer); timer = null; }
        if (!pendentes.size) return;
        var lote = Array.from(pendentes.entries());
        pendentes.clear();
        var classes = ['trabalho', 'cache'];
        for (var c = 0; c < classes.length; c++) {
          for (var i = 0; i < lote.length; i++) {
            if (lote[i][1].classe === classes[c]) ctx.enviar({ t: 'ls', k: lote[i][0], v: lote[i][1].v }, 'lote');
          }
        }
      } catch (e) {
        ctx.falhou('lote', e);
      }
    }

    function aoGravar(chave, valor) {
      var classe = classificar(chave);
      if (!classe) return;
      if (classe === 'fila') {
        // A fila é o que o técnico não pode perder: vai agora, sem lote (e fica lembrada na sessão, ver a seção 4).
        espelharFila(ctx, ls, valor, 'setItem');
        return;
      }
      pendentes.set(chave, { classe: classe, v: valor });
      if (timer === null) {
        timer = agendar(function () { timer = null; descarregar(); }, ESPERA_LOTE_MS);
      }
    }

    // A exclusão vai na hora e derruba a gravação ainda não enviada da mesma chave. Esperar o lote seria o lado
    // perigoso do atraso: se a página for morta nesses 400 ms, o nativo ficaria com uma chave que a página já
    // apagou (uma gc_zl_pend já enviada, devolvida depois, reenviaria registros). Atrasar uma gravação só perde o
    // último pedaço; atrasar uma exclusão ressuscita dado.
    function aoRemover(chave) {
      var classe = classificar(chave);
      if (!classe) return;
      pendentes.delete(chave);
      ctx.enviar({ t: 'lsDel', k: chave }, 'removeItem');
    }

    // O original vem sempre primeiro, e a exceção dele sobe intacta (nada de try em volta): o `lsS` e o despejo da
    // página dependem do QuotaExceededError chegar a eles, e uma gravação que falhou não pode ser espelhada.
    // Só o que vem depois do original é protegido, porque aí qualquer erro é nosso.
    proto.setItem = function setItem(chave, valor) {
      var resultado = setItemOriginal.apply(this, arguments);
      if (this === lsReal) {
        try { aoGravar(String(chave), String(valor)); } catch (e) { ctx.falhou('setItem', e); }
      }
      return resultado;
    };

    proto.removeItem = function removeItem(chave) {
      var resultado = removeItemOriginal.apply(this, arguments);
      if (this === lsReal) {
        try { aoRemover(String(chave)); } catch (e) { ctx.falhou('removeItem', e); }
      }
      return resultado;
    };

    // A página vai sumir ou ir para o fundo: o que está agrupado sai agora. O visibilitychange 'hidden' é o sinal
    // confiável no celular (o pagehide nem sempre dispara quando o sistema mata o app em segundo plano).
    var doc = win.document;
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', function () {
        if (doc.visibilityState === 'hidden') descarregar();
      });
    }
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('pagehide', function () { descarregar(); });
    }

    ctx.descarregadores.push(descarregar);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 4. Sentinela do localStorage, versões da fila e restauração (spec 6.4, "Quando restaurar" e "A fila tem versões")
  // ---------------------------------------------------------------------------------------------------------------

  // QUANDO É PERDA: sentinela ausente E localStorage da WebView vazio, lido no começo do documento, antes de qualquer
  // script da página. É uma decisão que desvia da spec (6.4 dizia "a falta de qualquer das duas sentinelas dispara a
  // restauração"), tomada porque a página também apaga a sentinela: o despejo por tamanho do `lsS` do campo.html
  // (quando a fila não cabe, derruba da maior chave para a menor tudo que o `_lsProtegida` não protege, e a sentinela
  // não está protegida) a leva com o aparelho cheio, e o site não muda. Tomar isso por perda pararia a carga justo sem
  // espaço, a restauração não teria onde pôr a sentinela e a carga seguinte pararia de novo: página em branco. A perda
  // de verdade (corrupção, troca de WebView, dados apagados) leva o localStorage da origem inteiro; o despejo da página
  // deixa no mínimo o que ela protege (msal e as chaves de trabalho). Custo aceito: um localStorage apagado só em
  // parte, com o processo vivo, não é visto como perda, e só a fila volta (pelas versões).
  //
  // A sentinela é uma chave da casca que a página nunca grava (o classificar a deixa fora do espelho). O valor não
  // importa, só a presença.
  var VALOR_SENTINELA = '1';

  // A MARCA DA PERDA. A regra do "localStorage vazio" só enxerga a primeira carga depois da perda: se a página rodar
  // antes de a restauração chegar, ela grava, e a carga seguinte acha chaves sem sentinela, que é a cara da faxina do
  // `lsS`. Caso que a criou: a perda que a trava da sessão (SESSAO_PAROU, abaixo) não deixou parar de novo; a página
  // gravou '[]' na fila e o gc_vivo, e a carga seguinte, tomada por faxina, ligaria o espelho e mandaria o '[]' por
  // cima da fila que o nativo guardou. Por isso, ao ver a perda, o script grava MARCA_PERDA (pelo original, antes do
  // stop) e, enquanto ela estiver no localStorage, toda carga é perda, tenha a WebView chaves ou sentinela, e roda
  // sem espelho. A exceção é a carga que aplica o retrato completo da perda: o localStorage dela acabou de voltar do
  // nativo, e ela espelha. A marca só sai quando a restauração inteira terminou, o localStorage E o IndexedDB das fotos
  // (o idbFim recebido e as gravações conferidas, na seção 5). Caso que criou a regra: a restauração do IndexedDB que
  // morria no meio (o técnico toca em Entrar logo depois da perda e o loginRedirect leva a página) não era retomada, e a
  // página dava por enviadas as fotos que só o nativo tinha. Com a marca de pé, a carga seguinte para e pede o retrato de
  // novo, e a restauração recomeça inteira (é idempotente: só volta o que falta na WebView, no localStorage e nas fotos,
  // e o que ela tem fica; ver A RESTAURAÇÃO NUNCA SOBRESCREVE). Quem segura o laço é o disjuntor do nativo (3
  // restaurações de perda por 24 h, contadas à parte das só do IndexedDB).
  // A da fila não mexe na marca. A página nunca a grava nem a apaga de propósito (o classificar a deixa fora do espelho
  // e da restauração); o despejo do `lsS` vai da maior chave para a menor e só chegaria a ela, que é pequena, depois de
  // derrubar todas as maiores que ele não protege (os caches).
  var VALOR_MARCA = '1';

  // A MEMÓRIA DA SESSÃO. O nativo registra o retrato leve uma vez por partida, e ele vale para toda carga dela: as
  // versões da fila que ele traz envelhecem. Caso: o técnico abre o app com pendência (versões ['[x]', '[]']), a página
  // envia e grava '[]' (espelhada, o nativo a põe na frente); uma recarga na mesma partida (loginRedirect do MSAL,
  // atualização do service worker, 'Tentar de novo') acharia '[]' igual a uma versão antiga e pararia a carga à toa.
  // O sessionStorage da origem dura o mesmo que a partida (a WebView o mantém entre as cargas e o esquece ao fechar),
  // e guarda três chaves, sempre pelo setItem original (o espelho só olha o localStorage):
  //   SESSAO_FILA     fnv1a32 da última fila que o script espelhou ou restaurou nesta sessão: o nativo a tem como a
  //                   mais nova, então a WebView com ela está em dia, diga o retrato o que disser;
  //   SESSAO_PAROU    esta sessão parou uma carga e o pedido ainda não foi atendido. O script nunca para duas: se o
  //                   nativo não atendesse o segundo pedido, a página ficaria em branco até matar o app. Sai quando um
  //                   retrato completo é aplicado (com a fila dele no lugar): senão, depois de uma restauração, a sessão
  //                   inteira (às vezes o dia, com o app vivo) não pararia mais carga nenhuma, e uma segunda perda nela,
  //                   ou a restauração interrompida, cairia na carga sem espelho;
  //   SESSAO_RETRATO  o id do último retrato completo aplicado: o mesmo retrato, de novo, regravaria sem espelhar por
  //                   cima do que a página fez depois dele;
  //   SESSAO_LS       o localStorage já foi mandado inteiro ao espelho recriado nesta sessão (ver reenviarLS).
  // Sem sessionStorage (falta, lança, ou a página o limpou no "limpar só o login"), vale a regra de antes: só as
  // versões do retrato.
  var SESSAO_FILA = 'gc_casca_fila_sessao';
  var SESSAO_PAROU = 'gc_casca_parou';
  var SESSAO_RETRATO = 'gc_casca_retrato_aplicado';
  var SESSAO_LS = 'gc_casca_ls_reenviado';

  // Captura o localStorage real e os métodos originais UMA vez, antes de qualquer embrulho e de qualquer script da
  // página. A restauração grava por eles (pelos embrulhados, ecoaria ao nativo o que acabou de vir dele) e o espelho
  // os chama por baixo do embrulho.
  function capturarLS(win) {
    var real = win.localStorage; // pode lançar SecurityError (armazenamento negado): o `tentar` de fora engole
    var proto = win.Storage && win.Storage.prototype;
    if (!real || !proto) return null;
    return {
      real: real,
      proto: proto,
      getItem: proto.getItem,
      setItem: proto.setItem,
      removeItem: proto.removeItem,
      sessao: capturarSessao(win),
    };
  }

  // O sessionStorage da origem, ou null. Ler `win.sessionStorage` pode lançar SecurityError, como o localStorage.
  function capturarSessao(win) {
    try { return win.sessionStorage || null; } catch (e) { return null; }
  }

  // Lê e grava a memória da sessão pelos métodos originais do Storage. Nunca lançam: sem sessionStorage (ou com um que
  // recusa), ler dá null, como se nada tivesse sido lembrado, e gravar não faz nada.
  function lerSessao(ls, chave) {
    try { return ls.sessao ? ls.getItem.call(ls.sessao, chave) : null; } catch (e) { return null; }
  }
  function gravarSessao(ls, chave, valor) {
    try { if (ls.sessao) ls.setItem.call(ls.sessao, chave, valor); } catch (e) { /* sem memória: a regra de antes */ }
  }
  function apagarSessao(ls, chave) {
    try { if (ls.sessao) ls.removeItem.call(ls.sessao, chave); } catch (e) { /* sem memória: nada a apagar */ }
  }

  // Manda a fila da WebView ao nativo e, se a mensagem saiu, lembra dela na sessão (SESSAO_FILA). É o caminho único da
  // fila para o nativo: o espelho (seção 3), a WebView à frente e a segunda parada recusada passam por aqui.
  function espelharFila(ctx, ls, valor, onde) {
    if (ctx.enviar({ t: 'ls', k: CHAVE_FILA, v: valor }, onde)) gravarSessao(ls, SESSAO_FILA, fnv1a32(valor));
  }

  // Grava pelo original e diz se coube. Nunca lança: a cota estourada (ou qualquer recusa) vira `false`, e quem chama
  // decide o que fazer com a chave que ficou de fora.
  function gravarOriginal(ls, chave, valor) {
    try {
      ls.setItem.call(ls.real, chave, valor);
      return true;
    } catch (e) {
      return false;
    }
  }

  // Para esta carga e pede ao nativo o retrato completo; o nativo recarrega a página com ele (modo 'restaurar').
  // O espelho é desligado antes do stop: se o stop falhar, a página roda, mas sem espelho até a próxima carga.
  // Uma vez por sessão (SESSAO_PAROU): se o nativo não atendesse o segundo pedido, a página ficaria em branco até matar
  // o app. Na segunda, a carga segue, sem stop e sem pedido, e o nativo é avisado (sem chave nem valor).
  // O mesmo vale, sem contar a sessão, quando o retrato traz `semParar: true` (o retrato sem conferência do nativo: o
  // disjuntor desarmou, o pedido veio torto ou o espelho não pôde ser lido). Caso que o criou: com a marca da perda e o
  // sessionStorage que não guarda a trava (a WebView recriada começa sem ele), toda carga parava e pedia, e o retrato
  // sem as versões da fila não evitava a parada da perda, que vem antes da conferência da fila. O espelho:
  //   'fila'   fica ligado, e a fila da WebView vai ao nativo (ela vence, porque é o que a página vai usar). Sem fila
  //            na WebView, só o aviso: nunca se manda apagar a fila do nativo;
  //   'perda'  fica desligado na carga inteira: a cópia boa está no nativo, e o que a página gravar agora não pode ir
  //            por cima dela. A sentinela não volta e a marca da perda fica: a partida seguinte pede o retrato.
  function pararCarga(ctx, ls, motivo) {
    var semParar = ctx.retrato.semParar === true;
    if (semParar || lerSessao(ls, SESSAO_PAROU) !== null) {
      if (motivo === 'perda') {
        // A marca da perda já desligaria o espelho (o `instalar` a confere), mas ela pode não ter cabido.
        ctx.espelhoDesligado = true;
      } else {
        var atual = ls.getItem.call(ls.real, CHAVE_FILA);
        if (atual !== null) espelharFila(ctx, ls, atual, 'fila');
      }
      ctx.falhou(motivo, new Error(semParar ? 'conferência ignorada: o nativo pediu para não parar'
        : 'conferência ignorada: já parou nesta sessão'));
      return;
    }
    gravarSessao(ls, SESSAO_PAROU, motivo);
    ctx.espelhoDesligado = true;
    try {
      ctx.win.stop();
      ctx.cargaParada = true;
    } catch (e) {
      ctx.falhou('stop', e);
    }
    ctx.enviar({ t: 'precisoRetrato', motivo: motivo }, 'precisoRetrato');
  }

  // A perda: grava a marca (antes do stop; ver A MARCA DA PERDA) e para a carga, ou, com a trava, segue sem espelho.
  // Se a marca não couber (o localStorage recusa até uma chave pequena), avisa sem chave e segue do mesmo jeito: sem
  // ela, vale só a regra do localStorage vazio.
  function declararPerda(ctx, ls) {
    if (!gravarOriginal(ls, MARCA_PERDA, VALOR_MARCA)) {
      ctx.falhou('marca', new Error('a marca da perda não coube no localStorage'));
    }
    pararCarga(ctx, ls, 'perda');
  }

  function temMarcaDePerda(ls) {
    return ls.getItem.call(ls.real, MARCA_PERDA) !== null;
  }

  // O id do retrato completo, quando é texto não vazio (o nativo gera um a cada retrato); senão null, e o retrato é
  // aplicado toda vez, como antes da regra.
  function idDoRetrato(retrato) {
    return typeof retrato.id === 'string' && retrato.id !== '' ? retrato.id : null;
  }

  // Regrava a sentinela pelo original. Se não couber (o aparelho cheio), avisa sem chave e segue: a falta dela não
  // para carga nenhuma enquanto a WebView tiver chaves (ver QUANDO É PERDA), e ela volta numa carga com espaço.
  // A casca nunca apaga chave da página para abrir espaço para ela.
  function gravarSentinela(ctx, ls) {
    if (gravarOriginal(ls, SENTINELA_LS, VALOR_SENTINELA)) return true;
    ctx.falhou('sentinela', new Error('a sentinela não coube no localStorage'));
    return false;
  }

  // Decide, antes da página, o que esta carga faz com o localStorage:
  //   modo 'restaurar' com id novo nesta sessão        → devolve o que o retrato traz (restaurarLS);
  //   o mesmo retrato completo de novo (mesmo id)       → segue como um leve (ele traz os mesmos campos);
  //   marca da perda no localStorage                   → perda, tenha a WebView chaves ou sentinela;
  //   sem sentinela, sem espelho                       → instalação nova: grava a sentinela, avisa ('sentinela') e
  //                                                       confere a fila (a que já estiver na WebView é espelhada);
  //   sem sentinela, com espelho, WebView vazia        → perda: grava a marca, para e pede o retrato;
  //   sem sentinela, com espelho, WebView com chaves   → a faxina da página levou a sentinela: regrava e confere
  //                                                       a fila;
  //   com sentinela, sem espelho                       → reenvia 'sentinela', confere a fila e manda o resto do
  //                                                       localStorage (reenviarLS);
  //   com sentinela, com espelho                       → confere a fila.
  // Fora da restauração, esta seção nunca escreve na página além da sentinela e da marca da perda.
  function conferirSentinelaEFila(ctx, ls) {
    var retrato = ctx.retrato;
    if (retrato.modo === 'restaurar') {
      var id = idDoRetrato(retrato);
      if (id === null || lerSessao(ls, SESSAO_RETRATO) !== id) {
        restaurarLS(ctx, ls);
        return;
      }
    }

    // A perda que ainda não foi restaurada vence o resto, inclusive a regra da faxina abaixo (ver A MARCA DA PERDA).
    if (temMarcaDePerda(ls)) {
      declararPerda(ctx, ls);
      return;
    }

    // Só `true` vale: um retrato torto não pode parar a carga do técnico.
    var temEspelho = retrato.temEspelho === true;
    var mandarOResto = false;
    if (ls.getItem.call(ls.real, SENTINELA_LS) === null) {
      if (!temEspelho) {
        if (gravarSentinela(ctx, ls)) mandarOResto = ctx.enviar({ t: 'sentinela' }, 'sentinela');
      } else if (ls.real.length === 0) {
        // Lido agora, antes de qualquer script da página: nesta hora só a perda de verdade deixa o localStorage vazio.
        // A marca gravada aqui faz as cargas seguintes também verem a perda, mesmo depois de a página gravar alguma
        // coisa (na carga que a trava da sessão não deixou parar), até a restauração chegar.
        declararPerda(ctx, ls);
        return;
      } else {
        // Não é perda: o despejo por tamanho do `lsS` levou a sentinela com o aparelho cheio (ver QUANDO É PERDA). O
        // que a WebView tem é o que a página deixou, e a fila é conferida abaixo, como em qualquer carga. O nativo já
        // marcou o espelho (`temEspelho`), então não há `sentinela` a mandar.
        gravarSentinela(ctx, ls);
      }
    } else if (!temEspelho) {
      // A sentinela está na WebView, mas o nativo não marcou o espelho (a `sentinela` da instalação se perdeu, ou o
      // banco dele foi recriado). Sem o reenvio, uma perda futura seria tomada por instalação nova e nada voltaria.
      // O nativo trata a mensagem repetida como a primeira.
      mandarOResto = ctx.enviar({ t: 'sentinela' }, 'sentinela');
    }

    conferirFila(ctx, ls);
    if (mandarOResto && !ctx.espelhoDesligado) reenviarLS(ctx, ls);
  }

  // O ESPELHO RECRIADO. O nativo sem a marca do espelho (temEspelho falso) com a WebView em uso é o banco dele que foi
  // recriado: o SQLite corrompido que o Android apaga e abre vazio, ou a `sentinela` da instalação que se perdeu. A fila
  // a conferirFila já mandou (sem versões no nativo, a da WebView está à frente); o resto do localStorage só chegaria a
  // ele quando a página o regravasse, e a gc_campo_ident é gravada uma vez, no login. Uma perda nesse meio tempo
  // devolveria a fila sem os rascunhos. Então vai tudo que é trabalho e cache (o trabalho primeiro), lido agora, antes
  // de qualquer script da página, uma vez por sessão (SESSAO_LS: o retrato leve da partida continua dizendo temEspelho
  // falso nas recargas dela). Só manda o que a WebView tem; nunca manda apagar. Se o canal recusar alguma, a marca da
  // sessão não entra e a carga seguinte manda de novo.
  function reenviarLS(ctx, ls) {
    if (lerSessao(ls, SESSAO_LS) !== null) return;
    var todas = true;
    var chaves = chavesDoEspelho(ls);
    for (var j = 0; j < chaves.length; j++) {
      var k = chaves[j];
      var v = ls.getItem.call(ls.real, k);
      if (v !== null && !ctx.enviar({ t: 'ls', k: k, v: v }, 'reenvio')) todas = false;
    }
    if (todas) gravarSessao(ls, SESSAO_LS, '1');
  }

  // As chaves de trabalho e de cache que o localStorage tem agora, o trabalho primeiro (prioridade maior), cada classe
  // na ordem do localStorage. A fila, a sentinela, a marca e o que a casca não espelha ficam de fora (ver CLASSES).
  function chavesDoEspelho(ls) {
    var real = ls.real;
    var trabalho = [];
    var cache = [];
    for (var i = 0; i < real.length; i++) {
      var chave = real.key(i);
      var classe = classificar(chave);
      if (classe === 'trabalho') trabalho.push(chave);
      else if (classe === 'cache') cache.push(chave);
    }
    return trabalho.concat(cache);
  }

  // Compara a fila da WebView com as versões do retrato (mais nova primeiro, até 3, em fnv1a32) e com a última que esta
  // sessão espelhou ou restaurou (SESSAO_FILA).
  function conferirFila(ctx, ls) {
    var versoes = Array.isArray(ctx.retrato.filaHashes) ? ctx.retrato.filaHashes : [];
    var atual = ls.getItem.call(ls.real, CHAVE_FILA);
    if (atual === null) {
      // A página que apaga a fila manda lsDel, e o nativo apaga as versões junto. Versões no nativo sem fila na
      // WebView é, então, a fila que se perdeu sem a página saber: trata como fila atrasada. Custa um recarregar a mais
      // numa partida rara; o contrário perderia a fila inteira.
      if (versoes.length) pararCarga(ctx, ls, 'fila');
      return;
    }
    var hash = fnv1a32(atual);
    // A mais nova vem antes: a página pode ter gravado A, B e A de novo, e a WebView com A está em dia.
    if (hash === versoes[0]) return;
    // A última que chegou ao nativo nesta sessão: ele a tem como a mais nova, mesmo que o retrato (registrado no começo
    // da partida) ainda não saiba.
    if (hash === lerSessao(ls, SESSAO_FILA)) return;
    if (versoes.indexOf(hash) > 0) {
      // Bate com uma versão antiga: a WebView voltou no tempo (despejo parcial) e o nativo está à frente.
      pararCarga(ctx, ls, 'fila');
      return;
    }
    // Não bate com nenhuma: a WebView está à frente (o nativo perdeu a última gravação, ou não tem versão nenhuma).
    espelharFila(ctx, ls, atual, 'fila');
  }

  // Devolve ao localStorage o que o retrato completo traz, pelos métodos originais (sem eco ao nativo, que já tem
  // tudo isso). Ordem: a fila, depois o trabalho, depois o cache, chave por chave; a que não couber vai para a lista
  // `naoCouberam` e a próxima ainda é tentada (uma pequena pode caber depois de uma grande). Na perda, a marca sai e a
  // sentinela entra só quando o IndexedDB também voltou (ctx.concluirPerda); na fila, a sentinela entra já.
  // A RESTAURAÇÃO NUNCA SOBRESCREVE: a chave de trabalho ou de cache que a WebView tem (com valor) fica como está, e só
  // as ausentes voltam (a fila tem a regra dela: juntarFilas). A que a WebView tem é a mais nova: o nativo só recebe o
  // que a página espelha, e uma carga sem espelho não manda nada. Caso que criou a regra: a restauração das fotos que
  // não termina (a marca fica) e o disjuntor do dia deixam a página rodar sem espelho, com o localStorage restaurado,
  // por até um dia; o técnico mexe nas pendências e nos rascunhos, e a restauração da janela seguinte gravava por cima a
  // versão velha do nativo. A perda de verdade leva o localStorage inteiro, e nela tudo volta. Custo aceito: o valor da
  // WebView fica no lugar do do nativo só quando ela não perdeu aquela chave, e aí ela é a mais nova. Como antes, a
  // chave que a página apagou numa carga sem espelho volta (a exclusão não chegou ao nativo). O que a WebView manteve
  // vai ao nativo logo depois do `restaurado` (reenviarOQueAWebViewManteve, no fim desta função), na perda.
  // A fila que voltou e o id do retrato ficam na memória da sessão (SESSAO_FILA e SESSAO_RETRATO), e a trava sai.
  // O `motivo` do retrato é o do pedido que ele atende. Com 'fila' o nativo manda `ls` vazio, e só a fila é regravada.
  // Do `ls` do retrato só entra o que o classificar diz que é trabalho ou cache: msal.*, a sentinela, a própria fila
  // (que vem no campo `fila`) e as preferências ficam de fora, mesmo que o nativo as mande por engano.
  function restaurarLS(ctx, ls) {
    var retrato = ctx.retrato;
    var origem = retrato.ls && typeof retrato.ls === 'object' ? retrato.ls : {};
    // Sem `motivo` conta como perda: uma marca que nunca saísse deixaria toda carga sem espelho, partida após partida.
    var daPerda = retrato.motivo !== 'fila';
    var naoCouberam = [];
    var chaves = 0;
    var fila = false;
    var juntada = null;

    if (typeof retrato.fila === 'string') {
      // Na perda, a fila que o técnico fez numa carga sem espelho (a trava, o semParar) entra junto com a do nativo.
      if (daPerda) juntada = juntarFilas(ctx, ls, retrato.fila);
      var valorFila = juntada !== null ? juntada : retrato.fila;
      fila = gravarOriginal(ls, CHAVE_FILA, valorFila);
      if (!fila) naoCouberam.push(CHAVE_FILA);
      // A do nativo, ele já tem como a mais nova. A junta só vale como em dia depois de chegar a ele (abaixo).
      else if (juntada === null) gravarSessao(ls, SESSAO_FILA, fnv1a32(valorFila));
    }

    var nomes = Object.keys(origem);
    var classes = ['trabalho', 'cache'];
    for (var c = 0; c < classes.length; c++) {
      for (var i = 0; i < nomes.length; i++) {
        var chave = nomes[i];
        var valor = origem[chave];
        if (classificar(chave) !== classes[c] || typeof valor !== 'string') continue;
        if (ls.getItem.call(ls.real, chave) !== null) continue; // a da WebView fica: A RESTAURAÇÃO NUNCA SOBRESCREVE
        if (gravarOriginal(ls, chave, valor)) chaves++;
        else naoCouberam.push(chave);
      }
    }

    if (daPerda) {
      // A perda só termina com o IndexedDB das fotos de volta (seção 5, ou o `instalar` sem ela): a marca sai pelo
      // original (sem eco), depois do que voltou, e antes da sentinela, que ganha o espaço dela. Se a carga morrer antes,
      // a seguinte ainda vê a perda e pede de novo (ver A MARCA DA PERDA). O retrato da fila não mexe na marca.
      ctx.restauracaoDePerda = true;
      ctx.concluirPerda = function () {
        ctx.concluirPerda = null; // uma vez só
        try { ls.removeItem.call(ls.real, MARCA_PERDA); } catch (e) { ctx.falhou('marca', e); }
        gravarSentinela(ctx, ls);
      };
    } else {
      // Por último a sentinela. Se não couber, o que voltou fica (inclusive o cache, que o técnico usa sem sinal): a
      // carga seguinte acha a WebView com chaves e não toma a falta da sentinela por perda.
      gravarSentinela(ctx, ls);
    }

    // Aplicado: o mesmo retrato numa recarga desta sessão segue como leve (ver SESSAO_RETRATO), e o pedido que parou a
    // carga está atendido, então a trava sai. Com a fila que não coube, fica: senão a fila nula com versões no nativo
    // pararia a carga seguinte e pediria o mesmo retrato que de novo não cabe.
    var id = idDoRetrato(retrato);
    if (id !== null) gravarSessao(ls, SESSAO_RETRATO, id);
    if (fila || typeof retrato.fila !== 'string') apagarSessao(ls, SESSAO_PAROU);

    ctx.enviar({ t: 'restaurado', chaves: chaves, naoCouberam: naoCouberam, fila: fila }, 'restaurado');
    // A junta é nova para o nativo: vai depois do restaurado, pelo caminho único da fila (e fica lembrada na sessão).
    if (juntada !== null && fila) espelharFila(ctx, ls, juntada, 'fila');
    // E o que a WebView manteve (a restauração não a sobrescreve) também é novo para ele: só a perda; a restauração da
    // fila traz o `ls` vazio, e vazio ali não quer dizer que o nativo não tem.
    if (daPerda) reenviarOQueAWebViewManteve(ctx, ls, origem);
  }

  // O QUE A WEBVIEW MANTEVE VAI AO NATIVO. A restauração da perda nunca sobrescreve a chave que a WebView tem (acima), e o
  // nativo ficaria com a cópia velha dela até a página regravar a chave: o rascunho do fechamento refeito numa carga sem
  // espelho só chegaria a ele quando o técnico mexesse nele de novo. Se a WebView fosse perdida OUTRA vez antes disso, a
  // restauração seguinte devolveria o rascunho de antes. Então, depois do `restaurado`, vai ao nativo cada chave de
  // trabalho e de cache cujo valor na WebView difere do `ls` do retrato (ou que o retrato não tem), o trabalho primeiro,
  // pelo mesmo `enviar` e rótulo do reenvio do espelho recriado. Só manda o que a WebView tem: nunca manda apagar. É de
  // melhor esforço: a chave que o canal recusar é avisada (só o rótulo) e as outras seguem, e a página a regrava no
  // próximo setItem. O que acabou de voltar do nativo é igual ao dele e não é mandado de volta.
  function reenviarOQueAWebViewManteve(ctx, ls, doNativo) {
    var chaves = chavesDoEspelho(ls);
    for (var j = 0; j < chaves.length; j++) {
      var k = chaves[j];
      var v = ls.getItem.call(ls.real, k);
      if (v === null || (typeof doNativo[k] === 'string' && doNativo[k] === v)) continue;
      ctx.enviar({ t: 'ls', k: k, v: v }, 'reenvio');
    }
  }

  // JUNTAR AS FILAS (só na restauração da perda). A WebView pode ter fila própria, feita numa carga que rodou sem espelho
  // com a marca de pé (a trava da sessão, o semParar do disjuntor): o técnico fechou OS sem sinal, e a fila e as fotos
  // ficaram só na WebView. Gravar a do nativo por cima apagaria esses itens, e a faxina de órfãos da página levaria as
  // fotos deles. Se a da WebView difere da do retrato, não é uma versão que o nativo tem (filaHashes, ou a última que
  // esta sessão espelhou) e as duas são listas em JSON, fica a do nativo mais os itens da WebView que ela não tem
  // (comparando o JSON de cada item). Prefere duplicar a perder: um item que mudou na WebView entra de novo ao lado do
  // antigo. Devolve o texto da junta, ou null (vale a do nativo, como antes).
  function juntarFilas(ctx, ls, doNativo) {
    var daWebView = ls.getItem.call(ls.real, CHAVE_FILA);
    if (daWebView === null || daWebView === doNativo) return null;
    var hash = fnv1a32(daWebView);
    var versoes = Array.isArray(ctx.retrato.filaHashes) ? ctx.retrato.filaHashes : [];
    if (versoes.indexOf(hash) >= 0 || hash === lerSessao(ls, SESSAO_FILA)) return null;
    var nativo = null;
    var webview = null;
    try {
      nativo = JSON.parse(doNativo);
      webview = JSON.parse(daWebView);
    } catch (e) { /* abaixo: o erro do JSON.parse cita o texto, e ele não vai ao nativo */ }
    if (!Array.isArray(nativo) || !Array.isArray(webview)) {
      ctx.falhou('fila', new Error('a fila da WebView não é uma lista em JSON: fica a do nativo'));
      return null;
    }
    var vistos = new Set();
    for (var i = 0; i < nativo.length; i++) vistos.add(JSON.stringify(nativo[i]));
    var junta = nativo.slice();
    for (var j = 0; j < webview.length; j++) {
      var item = JSON.stringify(webview[j]);
      if (vistos.has(item)) continue;
      vistos.add(item);
      junta.push(webview[j]);
    }
    return junta.length > nativo.length ? JSON.stringify(junta) : null;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 5. Espelho e restauração do IndexedDB das fotos (spec 6.3, item 4, e 6.4)
  // ---------------------------------------------------------------------------------------------------------------

  // O banco e a store do campo.html (`IDB_NAME`, `IDB_STORE`): fotos e vídeos das OS, das rondas e da APR, o espelho do
  // rascunho da ronda (rdraft:) e a programação offline. A store não tem keyPath: a chave vem sempre no put.
  var BANCO_FOTOS = 'gc_campo_fotos';
  var STORE_FOTOS = 'fotos';

  // Blob e File vão em pedaços de 512 KB: o vídeo chega a 15 MB e não pode virar um base64 inteiro na memória de um
  // aparelho de 4 GB. O nativo junta os pedaços pelo `id` e só cria a entrada no último (i === n-1).
  var TAMANHO_PEDACO = 524288;

  // O PRAZO DA SEÇÃO (ver comPrazo): a página espera para abrir o banco das fotos enquanto a conferência anda. É de
  // INATIVIDADE: reinicia a cada item ou pedaço que o nativo manda, e vence com ESPERA_INATIVIDADE_MS sem nada; com um
  // teto absoluto TETO_ABSOLUTO_MS desde o começo. Caso que criou a regra: o teto fixo de 15 s soltava a página no meio
  // de uma restauração saudável (vários vídeos de 15 MB, 512 KB por mensagem, num aparelho de 4 GB), e o envio da fila,
  // que roda no início com sinal, dava por enviadas as fotos que ainda não tinham chegado. Só o nativo que parou de
  // responder solta a página antes do teto.
  var ESPERA_INATIVIDADE_MS = 20000;
  var TETO_ABSOLUTO_MS = 180000;

  // Memória da sessão (ver A MEMÓRIA DA SESSÃO, na seção 4): a reconciliação já rodou nesta sessão da WebView.
  var SESSAO_IDB = 'gc_casca_idb_reconciliado';

  // O BANCO SENTINELA (BANCO_SENTINELA, `gc_casca`) quer dizer uma coisa só: a última restauração do IndexedDB desta
  // WebView terminou (ou não havia o que restaurar: a instalação nova). Só a existência dele conta (ele não guarda nada;
  // o de uma versão antiga da casca, com stores, vale igual). Toda restauração começa apagando-o, e ele só volta no fim
  // dela: com o idbFim recebido, o `n` batendo com as chaves que chegaram, e cada uma gravada, já presente na WebView ou
  // tocada pela página depois do prazo. A restauração que morre no meio (o loginRedirect, o renderer que morre num vídeo
  // grande) ou que não grava tudo (o disco cheio) deixa o banco faltando, e a carga seguinte restaura de novo: só as
  // chaves ausentes, sem passar por cima do que a WebView tem (ver restaurarIDB). Quem segura o laço do disco que recusa
  // sempre é o disjuntor do nativo (no máximo 3 restaurações só do IndexedDB por 24 h no aparelho, contadas fora da
  // cota do IndexedDB e à parte das de perda): estourado, ele responde idbRecusado, e a página abre na hora. Na perda
  // (a marca no localStorage), o mesmo vale para a marca, que só sai no fim (ver A MARCA DA PERDA, na seção 4).
  //
  // A RECONCILIAÇÃO (o banco sentinela de pé) nunca manda apagar no nativo: só reenvia o que falta lá. Uma chave que o
  // nativo tem e a WebView não pode ser a exclusão da página que se perdeu no canal, mas também o que ainda não voltou, e
  // na dúvida a cópia fica: o nativo só encolhe pelas exclusões da própria página, espelhadas na hora. Caso que criou a
  // regra: com o disco cheio, a restauração terminava sem gravar e sem registrar o que faltava, e a reconciliação da
  // partida seguinte apagava no nativo a foto que só ele tinha. Custo aceito: uma chave que a página apagou e cuja
  // exclusão se perdeu pode voltar numa restauração futura; a faxina de órfãos da página a limpa.
  //
  // A CARGA SEM ESPELHO (a perda que a trava não deixou parar, o stop que lançou, a marca da perda) não toca no
  // IndexedDB: nem restaura, nem reconcilia, nem cria ou apaga o banco sentinela. A faxina de órfãos da página que roda
  // assim (`idbKeys` + `idbDel` do campo.html, com o localStorage vazio) apaga fotos sem espelhar; quem as devolve é a
  // marca da perda, que leva a carga seguinte ao retrato completo, e a restauração da perda devolve o que falta no
  // IndexedDB junto com o localStorage, com o banco sentinela de pé ou não (o que a WebView tem fica: ver restaurarIDB).

  // Captura o IndexedDB e os métodos originais UMA vez, antes de qualquer embrulho e de qualquer script da página. A
  // restauração grava pelo put original (pelo embrulhado, ecoaria ao nativo o que acabou de vir dele).
  function capturarIDB(win) {
    var fabrica = win.indexedDB; // pode lançar SecurityError (armazenamento negado): o `tentar` de fora engole
    var proto = win.IDBObjectStore && win.IDBObjectStore.prototype;
    if (!fabrica || typeof fabrica.open !== 'function' || !proto) return null;
    return {
      fabrica: fabrica,
      abrir: fabrica.open,
      apagarBanco: fabrica.deleteDatabase,
      listarBancos: fabrica.databases,
      proto: proto,
      put: proto.put,
      apagar: proto['delete'],
      // Atados à janela, como no espelho do localStorage.
      agendar: win.setTimeout.bind(win),
      cancelar: win.clearTimeout.bind(win),
    };
  }

  function ehDasFotos(store) {
    return !!(store && store.name === STORE_FOTOS && store.transaction && store.transaction.db &&
      store.transaction.db.name === BANCO_FOTOS);
  }

  function ehBlob(win, valor) {
    return typeof win.Blob === 'function' && valor instanceof win.Blob;
  }

  // A operação que vai ao nativo para um valor do banco: texto, Blob/File (em pedaços, no envio) ou JSON. O JSON é feito
  // agora, no put: o banco guarda a cópia do momento do put, e a página pode mudar o objeto antes do complete. O erro
  // do JSON.stringify cita nomes de propriedade; vai um texto nosso no lugar.
  function representar(win, chave, valor) {
    if (typeof valor === 'string') return { t: 'put', k: chave, tipo: 'texto', v: valor };
    if (ehBlob(win, valor)) return { t: 'put', k: chave, blob: valor };
    var json;
    try { json = JSON.stringify(valor); } catch (e) { json = undefined; }
    if (typeof json !== 'string') throw new Error('valor sem representação em JSON: fica fora do espelho');
    return { t: 'put', k: chave, tipo: 'json', v: json };
  }

  // Base64 de um ArrayBuffer, em fatias de 32 K caracteres (o String.fromCharCode com 512 K argumentos estoura a pilha).
  function paraBase64(win, buffer) {
    var bytes = new Uint8Array(buffer);
    var partes = [];
    for (var p = 0; p < bytes.length; p += 0x8000) {
      partes.push(String.fromCharCode.apply(null, bytes.subarray(p, p + 0x8000)));
    }
    return win.btoa(partes.join(''));
  }

  function deBase64(win, texto) {
    var binario = win.atob(texto);
    var bytes = new Uint8Array(binario.length);
    for (var i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
    return bytes;
  }

  function chavesDoNativo(retrato) {
    var lista = Array.isArray(retrato.idbChaves) ? retrato.idbChaves : [];
    return lista.filter(function (k) { return typeof k === 'string'; });
  }

  function lerSessaoCtx(ctx, chave) { return ctx.ls ? lerSessao(ctx.ls, chave) : null; }
  function gravarSessaoCtx(ctx, chave, valor) { if (ctx.ls) gravarSessao(ctx.ls, chave, valor); }

  function fechar(db) {
    if (db) { try { db.close(); } catch (e) { /* já fechado */ } }
  }

  // O envio ao nativo, numa fila só: as operações saem na ordem dos complete, e um Blob termina todos os pedaços antes
  // da operação seguinte. Caso: a página grava um vídeo e logo o apaga; com o idbDel no meio dos pedaços, o último
  // pedaço chegaria depois dele, e o nativo ficaria com o vídeo que a página apagou.
  function criarEnvioIDB(ctx) {
    var win = ctx.win;
    var cadeia = Promise.resolve();
    var contador = 0;
    // O id vira nome de arquivo no nativo (files/espelho/tmp/<id>.parte): só [a-z0-9-]. Único por gravação (o contador)
    // e entre cargas (o começo), porque as partes de uma carga que morreu no meio ficam lá até 24 h.
    var prefixo = Math.floor(Math.random() * 0x7fffffff).toString(36) + '-' + Date.now().toString(36);

    function enviarBlob(k, blob) {
      var id = prefixo + '-' + (++contador);
      var n = Math.max(1, Math.ceil(blob.size / TAMANHO_PEDACO)); // o vazio vai num pedaço só, vazio
      var mime = typeof blob.type === 'string' ? blob.type : '';
      function pedaco(i) {
        if (i >= n) return undefined;
        // Um pedaço por vez: só ele fica na memória, em bytes e em base64.
        return blob.slice(i * TAMANHO_PEDACO, (i + 1) * TAMANHO_PEDACO).arrayBuffer().then(function (buffer) {
          var saiu = ctx.enviar({ t: 'idbPedaco', k: k, id: id, i: i, n: n, mime: mime, b64: paraBase64(win, buffer) },
            'idbPedaco');
          // Com o canal fora, o resto não adianta: sem o último pedaço o nativo não cria a entrada. A reconciliação da
          // próxima partida manda de novo.
          return saiu ? pedaco(i + 1) : undefined;
        });
      }
      return pedaco(0);
    }

    function enviar(op) {
      if (op.t === 'del') {
        ctx.enviar({ t: 'idbDel', k: op.k }, 'idbDel');
        return undefined;
      }
      if (op.blob) return enviarBlob(op.k, op.blob);
      ctx.enviar({ t: 'idbPut', k: op.k, tipo: op.tipo, v: op.v }, 'idbPut');
      return undefined;
    }

    return {
      // Devolve a promessa da fila até esta operação sair (nunca rejeita): a reconciliação só lê o valor seguinte
      // depois dela.
      operacao: function (op) {
        cadeia = cadeia.then(function () { return enviar(op); }).then(null, function (e) { ctx.falhou('idbEnvio', e); });
        return cadeia;
      },
    };
  }

  // Embrulha IDBObjectStore.prototype.put e delete e espelha só o banco e a store das fotos. O original vem primeiro, e
  // a exceção dele sobe intacta; a operação fica anotada na transação e só vai ao nativo no `complete` dela: a
  // transação que aborta não gravou nada. get, getAll, getAllKeys e o resto ficam intocados.
  function instalarEspelhoIDB(ctx, idb, envio, estado) {
    var putOriginal = idb.put;
    var apagarOriginal = idb.apagar;
    var porTransacao = new WeakMap(); // transação -> Map(chave -> última operação)

    function anotar(store, op) {
      var tx = store.transaction;
      var ops = porTransacao.get(tx);
      if (!ops) {
        ops = new Map();
        porTransacao.set(tx, ops);
        // Pelo addEventListener: o oncomplete é da página (o idbPut do campo.html resolve a promessa nele). Na
        // transação abortada este ouvinte nunca roda, e o WeakMap solta as operações junto com ela.
        tx.addEventListener('complete', function () {
          porTransacao['delete'](tx);
          ops.forEach(function (o) { envio.operacao(o); });
        });
      }
      // Na mesma transação vence a última operação de cada chave (é o que o complete deixou no banco).
      ops.set(op.k, op);
    }

    // As chaves do campo.html são texto; uma que não seja não tem como ir ao nativo (ele guarda por texto).
    function registrar(store, chave, criarOp, onde) {
      if (!ehDasFotos(store)) return;
      if (typeof chave !== 'string') {
        ctx.falhou(onde, new Error('chave que não é texto: fica fora do espelho'));
        return;
      }
      // Depois do prazo a página já abriu o banco e mexe nele: a restauração atrasada pula esta chave (ver O TETO).
      // Anotada na chamada, não no complete: a transação da página foi criada antes da que a restauração criaria.
      if (estado.vencido) estado.tocadas.add(chave);
      anotar(store, criarOp());
    }

    idb.proto.put = function put(valor, chave) {
      var resultado = putOriginal.apply(this, arguments);
      try {
        registrar(this, chave, function () { return representar(ctx.win, chave, valor); }, 'idbPut');
      } catch (e) {
        ctx.falhou('idbPut', e);
      }
      return resultado;
    };

    idb.proto['delete'] = function apagar(chave) {
      var resultado = apagarOriginal.apply(this, arguments);
      try {
        registrar(this, chave, function () { return { t: 'del', k: chave }; }, 'idbDel');
      } catch (e) {
        ctx.falhou('idbDel', e);
      }
      return resultado;
    };
  }

  // Decide, antes de a página abrir o banco das fotos, o que esta carga (com espelho) faz com o IndexedDB. Devolve uma
  // Promise que nunca rejeita; o `comPrazo` a corta (ver O PRAZO DA SEÇÃO).
  //   restauração da perda (retrato completo, motivo   → restaura do nativo as chaves ausentes na WebView, esteja o
  //   'perda' ou sem motivo)                              banco sentinela de pé ou não (junto com o localStorage);
  //   sem indexedDB.databases()                        → "não sei": avisa e segue sem restaurar nem reconciliar;
  //   sem o banco sentinela                            → perda só do IndexedDB (ou a restauração que não terminou):
  //                                                       com espelho no nativo, restaura só as chaves ausentes; sem
  //                                                       (instalação nova), só cria o banco sentinela;
  //   com o banco sentinela                            → reconcilia, uma vez por sessão.
  function conferirIDB(ctx, idb, envio, estado) {
    var doNativo = chavesDoNativo(ctx.retrato);
    // O localStorage acabou de voltar do retrato completo (seção 4). Sem o IndexedDB junto, as fotos que ele cita e a
    // WebView perdeu (ou que a faxina de órfãos da página apagou numa carga sem espelho) não voltariam.
    if (ctx.restauracaoDePerda) return restaurarIDB(ctx, idb, envio, estado, 'perda', doNativo);
    if (typeof idb.listarBancos !== 'function') {
      ctx.falhou('idb', new Error('indexedDB.databases() indisponível: sem conferência do IndexedDB nesta carga'));
      return Promise.resolve();
    }
    return new Promise(function (ok) { ok(idb.listarBancos.call(idb.fabrica)); }) // a chamada que lança vira recusa
      .then(function (lista) {
        // Depois do prazo a página já abriu o banco das fotos: restaurar ou reconciliar agora seria agir às cegas. A
        // próxima carga confere de novo.
        if (estado.vencido) return undefined;
        var nomes = new Set();
        (Array.isArray(lista) ? lista : []).forEach(function (d) { if (d && typeof d.name === 'string') nomes.add(d.name); });
        if (!nomes.has(BANCO_SENTINELA)) {
          if (ctx.retrato.temEspelho === true) return restaurarIDB(ctx, idb, envio, estado, 'idb', doNativo);
          return criarCasca(ctx, idb);
        }
        if (lerSessaoCtx(ctx, SESSAO_IDB) !== null) return undefined;
        return reconciliar(ctx, idb, envio, estado, nomes.has(BANCO_FOTOS), doNativo);
      })
      .then(null, function (e) { ctx.falhou('idb', e); });
  }

  // A RECONCILIAÇÃO, com o banco sentinela de pé e o espelho ligado (então sem a marca da perda): a WebView é a verdade,
  // e o que falta no nativo vai a ele. Nunca manda apagar nada lá (ver A RECONCILIAÇÃO).
  //   a store das fotos vazia e idbChaves não vazio → perda só do IndexedDB: restaura (nenhuma faxina da página esvazia
  //                                                   o banco inteiro; o despejo do Chromium pode levar um banco e
  //                                                   deixar o outro);
  //   chave da WebView que falta em idbChaves        → reenvia (o espelho perdeu a gravação: canal fora, app morto no
  //                                                   meio dos pedaços);
  //   chave de idbChaves que falta na WebView        → nada.
  // Uma vez por sessão da WebView (SESSAO_IDB): o idbChaves do retrato leve é o do começo da partida e envelhece dentro
  // dela; numa recarga ele reenviaria as mesmas fotos de novo. Sem sessionStorage, roda em toda carga.
  // O `pronto` espera só a decisão; os reenvios seguem depois, uma chave por vez (lida, mandada, e só então a seguinte:
  // um vídeo de 15 MB por vez na memória, nunca todos), e a marca da sessão entra depois do último. Só lê da página.
  function reconciliar(ctx, idb, envio, estado, temFotos, doNativo) {
    var aberto = temFotos ? abrirFotosParaLer(ctx, idb) : Promise.resolve(null);
    return aberto.then(function (db) {
      if (temFotos && !db) return undefined; // o erro já foi avisado; a próxima carga confere de novo
      return (db ? lerChaves(ctx, db) : Promise.resolve([])).then(function (locais) {
        if (locais === null || estado.vencido) { fechar(db); return undefined; }
        if (!locais.length && doNativo.length) {
          fechar(db);
          return restaurarIDB(ctx, idb, envio, estado, 'idb', doNativo);
        }
        reenviarOQueFalta(ctx, db, envio, locais, new Set(doNativo));
        return undefined;
      });
    });
  }

  // Manda ao nativo as `locais` que ele não tem (`noNativo`), uma por vez, fecha o banco e marca a sessão se passou por
  // todas. Não segura a página: é o fim da reconciliação e da restauração.
  function reenviarOQueFalta(ctx, db, envio, locais, noNativo) {
    var faltam = locais.filter(function (k) { return !noNativo.has(k); });
    return reenviar(ctx, db, envio, faltam).then(function (terminou) {
      fechar(db);
      if (terminou) gravarSessaoCtx(ctx, SESSAO_IDB, '1');
    });
  }

  // Abre o banco das fotos só para ler. Ele estava na lista do databases(); se sumiu desde então, o open o criaria vazio
  // e a reconciliação o tomaria por perda: aborta, nada é criado, e a próxima carga confere de novo.
  function abrirFotosParaLer(ctx, idb) {
    return new Promise(function (ok) {
      var r;
      try { r = idb.abrir.call(idb.fabrica, BANCO_FOTOS); } catch (e) { ctx.falhou('idbReconciliar', e); ok(null); return; }
      r.onupgradeneeded = function () { r.transaction.abort(); };
      r.onerror = function () { ctx.falhou('idbReconciliar', r.error); ok(null); };
      r.onsuccess = function () {
        var db = r.result;
        // Uma versão nova da página que suba a versão do banco não pode ficar presa nesta conexão (os reenvios param).
        db.onversionchange = function () { db.close(); };
        if (db.objectStoreNames.contains(STORE_FOTOS)) { ok(db); return; }
        db.close();
        ctx.falhou('idbReconciliar', new Error('o banco das fotos está sem a store'));
        ok(null);
      };
    });
  }

  // As chaves (só elas) da store das fotos, ou null em erro.
  function lerChaves(ctx, db) {
    return new Promise(function (ok) {
      try {
        var pedido = db.transaction(STORE_FOTOS, 'readonly').objectStore(STORE_FOTOS).getAllKeys();
        pedido.onsuccess = function () {
          ok((pedido.result || []).filter(function (k) { return typeof k === 'string'; }));
        };
        pedido.onerror = function () { ctx.falhou('idbReconciliar', pedido.error); ok(null); };
      } catch (e) {
        ctx.falhou('idbReconciliar', e);
        ok(null);
      }
    });
  }

  // Lê e manda as `chaves`, uma por vez: a seguinte só é lida depois de a anterior sair inteira pela fila do envio.
  // Resolve true se passou por todas, false se parou num erro (o banco fechou: a próxima carga reconcilia de novo).
  function reenviar(ctx, db, envio, chaves) {
    var i = 0;
    function proxima() {
      if (i >= chaves.length) return true;
      var k = chaves[i++];
      return lerValor(db, k).then(function (lido) {
        // Sumiu desde a lista: a página a apagou, e o espelho já mandou o idbDel.
        if (!lido.achou) return proxima();
        var op;
        try { op = representar(ctx.win, k, lido.valor); } catch (e) { ctx.falhou('idbReconciliar', e); return proxima(); }
        return envio.operacao(op).then(proxima);
      });
    }
    return Promise.resolve().then(proxima).then(null, function (e) { ctx.falhou('idbReconciliar', e); return false; });
  }

  function lerValor(db, k) {
    return new Promise(function (ok, falha) {
      var pedido = db.transaction(STORE_FOTOS, 'readonly').objectStore(STORE_FOTOS).get(k); // lança com o banco fechado
      pedido.onsuccess = function () { ok({ achou: pedido.result !== undefined, valor: pedido.result }); };
      pedido.onerror = function () { falha(pedido.error); };
    });
  }

  // A RESTAURAÇÃO: apaga o banco sentinela (ver O BANCO SENTINELA), pede ao nativo o que ele guarda
  // ({t:'idbPedir', motivo}) e grava cada item no banco real pelo put original, sem espelhar. Respostas:
  // {t:'idbItem', k, tipo, v} e {t:'idbPedaco', k, i, n, mime, b64} (pedaços de um Blob, na ordem ou não), e no fim
  // {t:'idbFim', n}, com `n` = quantas entradas (chaves) o nativo mandou; ou {t:'idbRecusado'}, quando o disjuntor do
  // nativo não deixa (a página abre na hora, e a próxima janela tenta de novo).
  // O `motivo` vai ao nativo porque o disjuntor dele conta a restauração uma vez só e em separado: a da perda ('perda')
  // já foi contada no precisoRetrato; a só do IndexedDB ('idb') é contada aqui, na conta dela.
  // As duas gravam só as chaves AUSENTES na WebView e nunca sobrescrevem uma que existe: o espelho pode ter perdido a
  // última gravação de um rascunho, ou a página rodou sem espelho depois de uma restauração da perda que não terminou
  // (ver A RESTAURAÇÃO NUNCA SOBRESCREVE, na seção 4), e o da WebView é o novo. Na 'perda', no fim, a perda termina
  // (ctx.concluirPerda: sai a marca, entra a sentinela).
  // Terminou (idbFim com o `n` batendo, nenhuma falha, todo Blob inteiro, toda chave resolvida): o banco sentinela volta
  // e o que só a WebView tem vai ao nativo (o mesmo reenvio da reconciliação). Não terminou: avisa só com contagens, e a
  // carga seguinte restaura de novo. Uma chave que o idbChaves anunciou e o nativo não mandou não conta: o `n` é o que ele
  // mandou (o blob ilegível no espelho fica de fora lá, com aviso no log dele), e contá-la travaria a perda para sempre.
  // Depois do prazo a página já abriu o banco: o que chega atrasado ainda é gravado, menos o que a página tocou
  // (`estado.tocadas`, que conta como resolvido: o dela vence), e o idbFim atrasado ainda termina a restauração.
  function restaurarIDB(ctx, idb, envio, estado, motivo, doNativo) {
    var win = ctx.win;
    var daPerda = motivo === 'perda';
    return new Promise(function (resolver) {
      var recebidas = new Set();  // as chaves que chegaram, inteiras ou não
      var resolvidas = new Set(); // gravadas, já presentes ou tocadas pela página depois do prazo
      var falhas = 0;
      var fim = false;
      var pedacos = new Map(); // chave -> { n, mime, partes, chegaram }
      var banco = Promise.resolve(null); // o banco das fotos, aberto depois de o banco sentinela sair
      var gravacoes = Promise.resolve();

      function gravar(k, valor) {
        gravacoes = gravacoes.then(function () {
          return banco.then(function (db) {
            if (!db) { falhas++; return undefined; }
            // O que a página gravou ou apagou depois do prazo vence a cópia que chega atrasada.
            if (estado.tocadas.has(k)) { resolvidas.add(k); return undefined; }
            return gravarSeAusente(idb, db, k, valor).then(function (gravou) {
              if (gravou) resolvidas.add(k); else falhas++;
            });
          });
        });
      }

      function inteiro(x) { return typeof x === 'number' && x % 1 === 0; }

      function receberPedaco(m) {
        var k = m.k;
        var n = m.n;
        var i = m.i;
        if (typeof k !== 'string') { falhas++; return; }
        recebidas.add(k);
        if (!inteiro(n) || n < 1 || !inteiro(i) || i < 0 || i >= n || typeof m.b64 !== 'string') { falhas++; return; }
        var p = pedacos.get(k);
        if (!p) {
          p = { n: n, mime: typeof m.mime === 'string' ? m.mime : '', partes: new Array(n), chegaram: 0 };
          pedacos.set(k, p);
        }
        if (p.n !== n || p.partes[i]) { falhas++; return; }
        try { p.partes[i] = deBase64(win, m.b64); } catch (e) { falhas++; return; }
        p.chegaram++;
        if (p.chegaram === p.n) {
          pedacos['delete'](k);
          gravar(k, new win.Blob(p.partes, { type: p.mime }));
        }
      }

      function receberItem(m) {
        if (typeof m.k !== 'string') { falhas++; return; }
        recebidas.add(m.k);
        if (typeof m.v !== 'string') { falhas++; return; }
        var valor;
        if (m.tipo === 'texto') valor = m.v;
        else if (m.tipo === 'json') {
          try { valor = JSON.parse(m.v); } catch (e) { falhas++; return; }
        } else { falhas++; return; }
        gravar(m.k, valor);
      }

      function terminou(n) {
        if (n !== recebidas.size || falhas || pedacos.size) return false;
        var todas = true;
        recebidas.forEach(function (k) { if (!resolvidas.has(k)) todas = false; });
        return todas;
      }

      function concluir(n) {
        if (!terminou(n)) {
          banco.then(fechar);
          // Só contagens: nada de chave nem de valor.
          ctx.falhou('idbRestaurar', new Error('restauração incompleta: ' + recebidas.size + ' de ' +
            (inteiro(n) ? n : '?') + ' entradas, ' + falhas + ' falhas, ' + pedacos.size +
            ' sem todos os pedaços; a próxima carga restaura de novo'));
          return undefined;
        }
        return criarCasca(ctx, idb).then(function () {
          // Mesmo sem o banco sentinela (o disco cheio pegou só ele), as fotos voltaram: a perda termina, e a carga
          // seguinte confere de novo só as ausentes, que já estão todas.
          if (daPerda && ctx.concluirPerda) ctx.concluirPerda();
          var noNativo = new Set(doNativo);
          recebidas.forEach(function (k) { noNativo.add(k); });
          return banco.then(function (db) {
            if (!db) return undefined;
            return lerChaves(ctx, db).then(function (locais) {
              if (locais === null) { fechar(db); return undefined; }
              reenviarOQueFalta(ctx, db, envio, locais, noNativo);
              return undefined;
            });
          });
        });
      }

      ctx.ouvirNativo(function (m) {
        if (fim || !m || typeof m !== 'object') return;
        if (m.t === 'idbItem') { estado.atividade(); receberItem(m); }
        else if (m.t === 'idbPedaco') { estado.atividade(); receberPedaco(m); }
        else if (m.t === 'idbFim') {
          fim = true;
          gravacoes.then(function () { return concluir(m.n); })
            .then(null, function (e) { ctx.falhou('idbRestaurar', e); })
            .then(function () { resolver(); });
        } else if (m.t === 'idbRecusado') {
          fim = true;
          banco.then(fechar);
          ctx.falhou('idbRestaurar', new Error('o nativo recusou a restauração (o disjuntor dele, 3 por 24 h): a ' +
            'próxima janela tenta de novo'));
          resolver();
        }
      });

      // O pedido só sai com o banco sentinela apagado e o banco das fotos aberto. Sem um dos dois, nada a fazer nesta
      // carga: a restauração não terminou, e a seguinte tenta de novo. Se o pedido nem sai (o canal caiu), também.
      apagarCasca(ctx, idb).then(function (apagou) {
        if (!apagou || estado.vencido || fim) { resolver(); return undefined; }
        banco = abrirParaRestaurar(ctx, idb);
        return banco.then(function (db) {
          if (!db || estado.vencido || fim) { fechar(db); resolver(); return; }
          if (!ctx.enviar({ t: 'idbPedir', motivo: motivo }, 'idbPedir')) { fechar(db); resolver(); }
        });
      });
    });
  }

  // Abre o banco das fotos para a restauração como o idb() do campo.html o criaria (versão 1 e a store, se faltar). Se
  // o banco existe sem a store, não há como criá-la sem subir a versão, e a página (que abre na 1) quebraria: desiste.
  function abrirParaRestaurar(ctx, idb) {
    return new Promise(function (ok) {
      var r;
      try { r = idb.abrir.call(idb.fabrica, BANCO_FOTOS); } catch (e) { ctx.falhou('idbRestaurar', e); ok(null); return; }
      r.onupgradeneeded = function () {
        var db = r.result;
        if (!db.objectStoreNames.contains(STORE_FOTOS)) db.createObjectStore(STORE_FOTOS);
      };
      r.onsuccess = function () {
        var db = r.result;
        // Uma versão nova da página que suba a versão do banco não pode ficar presa nesta conexão.
        db.onversionchange = function () { db.close(); };
        if (db.objectStoreNames.contains(STORE_FOTOS)) { ok(db); return; }
        db.close();
        ctx.falhou('idbRestaurar', new Error('o banco das fotos existe sem a store'));
        ok(null);
      };
      r.onerror = function () { ctx.falhou('idbRestaurar', r.error); ok(null); };
    });
  }

  // Grava uma entrada pelo put original, numa transação só dela, só se a chave não está lá: conta a chave antes, na
  // mesma transação (a chave presente resolve do mesmo jeito: true, e o valor da WebView fica). Resolve false se a
  // transação não terminou (o disco cheio aborta, ou o put lança). Nunca rejeita.
  function gravarSeAusente(idb, db, k, valor) {
    return new Promise(function (ok) {
      try {
        var tx = db.transaction(STORE_FOTOS, 'readwrite');
        var store = tx.objectStore(STORE_FOTOS);
        tx.oncomplete = function () { ok(true); };
        tx.onabort = function () { ok(false); };
        var conta = store.count(k);
        conta.onsuccess = function () {
          if (conta.result !== 0) return;
          try { idb.put.call(store, valor, k); } catch (e) { try { tx.abort(); } catch (_) { /* já terminou */ } }
        };
      } catch (e) {
        ok(false);
      }
    });
  }

  // Apaga o banco sentinela (o começo de toda restauração). Resolve true quando ele não existe mais (inclusive quando nem
  // existia), false se o apagar falhou (avisado). Um apagar que nunca responde fica para o prazo da seção.
  function apagarCasca(ctx, idb) {
    return new Promise(function (ok) {
      var r;
      try { r = idb.apagarBanco.call(idb.fabrica, BANCO_SENTINELA); } catch (e) { ctx.falhou('idbSentinela', e); ok(false); return; }
      r.onsuccess = function () { ok(true); };
      r.onerror = function () { ctx.falhou('idbSentinela', r.error); ok(false); };
    });
  }

  // Cria o banco sentinela (vazio, versão 1; um que já existe só é aberto e fechado). Resolve true se deu, false se não
  // (avisado). Nunca rejeita.
  function criarCasca(ctx, idb) {
    return new Promise(function (ok) {
      var r;
      try { r = idb.abrir.call(idb.fabrica, BANCO_SENTINELA); } catch (e) { ctx.falhou('idbSentinela', e); ok(false); return; }
      r.onsuccess = function () { fechar(r.result); ok(true); };
      r.onerror = function () { ctx.falhou('idbSentinela', r.error); ok(false); };
    });
  }

  // O pedido que a página recebe do open do banco das fotos enquanto a conferência não termina. Tem o que o idb() do
  // campo.html usa (onupgradeneeded, onsuccess, onerror e result) e o resto de um IDBOpenDBRequest que alguém poderia
  // ler. `repassar` abre o real e repassa cada evento dele, com o result e o error copiados antes. A exceção de um
  // ouvinte da página sobe para o real, como subiria sem a casca (no upgradeneeded, ela aborta a versão nova).
  function criarPedidoSegurado(ctx) {
    var ouvintes = Object.create(null);
    var pedido = {
      result: undefined,
      error: null,
      readyState: 'pending',
      source: null,
      transaction: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
      addEventListener: function (tipo, fn) {
        if (typeof fn !== 'function') return;
        (ouvintes[tipo] = ouvintes[tipo] || []).push(fn);
      },
      removeEventListener: function (tipo, fn) {
        if (ouvintes[tipo]) ouvintes[tipo] = ouvintes[tipo].filter(function (f) { return f !== fn; });
      },
    };

    function disparar(tipo, evento) {
      var noAtributo = pedido['on' + tipo];
      if (typeof noAtributo === 'function') noAtributo.call(pedido, evento);
      var lista = (ouvintes[tipo] || []).slice();
      for (var i = 0; i < lista.length; i++) lista[i].call(pedido, evento);
    }

    function copiar(real) {
      try { pedido.result = real.result; } catch (e) { /* ainda sem resultado */ }
      try { pedido.error = real.error; } catch (e) { /* idem */ }
      pedido.readyState = real.readyState;
      pedido.transaction = real.transaction;
    }

    function repassar(abrirReal) {
      var real;
      try {
        real = abrirReal();
      } catch (e) {
        // O open real lançou (um nome ou uma versão que ele recusa): a página recebe o erro pelo onerror.
        pedido.error = e;
        pedido.readyState = 'done';
        try { disparar('error', { type: 'error', target: pedido }); } catch (e2) { ctx.falhou('idbOpen', e2); }
        return;
      }
      ['upgradeneeded', 'success', 'error', 'blocked'].forEach(function (tipo) {
        real.addEventListener(tipo, function (evento) {
          copiar(real);
          disparar(tipo, evento);
        });
      });
    }

    return { pedido: pedido, repassar: repassar };
  }

  // Embrulha o `open` do window.indexedDB: o do banco das fotos espera o `pronto` da conferência; os outros bancos
  // passam direto, e o das fotos também, depois dele.
  function segurarAbertura(ctx, idb, pronto) {
    var liberado = false;
    pronto.then(function () { liberado = true; });
    idb.fabrica.open = function open(nome) {
      var dasFotos;
      try { dasFotos = String(nome) === BANCO_FOTOS; } catch (e) { dasFotos = false; }
      if (liberado || !dasFotos) return idb.abrir.apply(this, arguments);
      var fabrica = this;
      var argumentos = arguments;
      var segurado = criarPedidoSegurado(ctx);
      pronto.then(function () { segurado.repassar(function () { return idb.abrir.apply(fabrica, argumentos); }); });
      return segurado.pedido;
    };
  }

  // O PRAZO DA SEÇÃO (ESPERA_INATIVIDADE_MS sem nada do nativo, ou TETO_ABSOLUTO_MS desde o começo): o `pronto` (e com
  // ele o open da página) espera a conferência, seja o que for que não responda: o databases(), um open, o apagar do
  // banco sentinela, o nativo. `estado.atividade()` (a restauração chama a cada item ou pedaço) reinicia a espera. No
  // prazo, `estado.vencido` liga: daí em diante a conferência não decide mais nada, e a restauração atrasada pula as
  // chaves que a página gravou ou apagou (`estado.tocadas`, anotadas pelo espelho).
  function comPrazo(ctx, idb, estado, conferir) {
    return new Promise(function (resolver) {
      var solto = false;
      var inativo = null;
      var absoluto = null;
      function soltar() {
        if (solto) return;
        solto = true;
        if (inativo !== null) { idb.cancelar(inativo); inativo = null; }
        if (absoluto !== null) { idb.cancelar(absoluto); absoluto = null; }
        resolver();
      }
      function vencer(motivo) {
        if (solto) return;
        estado.vencido = true;
        ctx.falhou('idb', new Error(motivo));
        soltar();
      }
      function armar() {
        if (solto) return;
        if (inativo !== null) idb.cancelar(inativo);
        inativo = idb.agendar(function () {
          inativo = null;
          vencer('a conferência do IndexedDB ficou 20 s sem resposta: a página segue');
        }, ESPERA_INATIVIDADE_MS);
      }
      estado.atividade = armar;
      armar();
      absoluto = idb.agendar(function () {
        absoluto = null;
        vencer('a conferência do IndexedDB passou de 180 s: a página segue');
      }, TETO_ABSOLUTO_MS);
      var conferencia;
      try { conferencia = conferir(); } catch (e) { ctx.falhou('idb', e); }
      Promise.resolve(conferencia).then(soltar, function (e) { ctx.falhou('idb', e); soltar(); });
    });
  }

  // Liga a seção 5: o espelho, a conferência da partida e o open segurado até ela terminar (ou até o prazo). A carga
  // parada vai recarregar, e a carga sem espelho não toca no IndexedDB (ver A CARGA SEM ESPELHO): nas duas, nada é
  // embrulhado, e o open da página passa direto.
  function instalarIDB(ctx) {
    if (ctx.cargaParada || ctx.espelhoDesligado) return;
    var idb = capturarIDB(ctx.win);
    if (!idb) return;
    // vencido: o prazo passou; tocadas: as chaves que a página mexeu depois dele; atividade: o comPrazo a troca.
    var estado = { vencido: false, tocadas: new Set(), atividade: function () {} };
    var envio = criarEnvioIDB(ctx);
    instalarEspelhoIDB(ctx, idb, envio, estado);
    // Daqui em diante, na carga da restauração da perda, é esta seção que a termina (no fim da restauração dela).
    if (ctx.restauracaoDePerda) ctx.idbCuidaDaPerda = true;
    var pronto = comPrazo(ctx, idb, estado, function () { return conferirIDB(ctx, idb, envio, estado); });
    ctx.prontos.push(pronto);
    segurarAbertura(ctx, idb, pronto);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 6. window.open: o login da Microsoft e o "Conectar conta Fracttal" (spec 6.3, itens 1 e 2)
  // ---------------------------------------------------------------------------------------------------------------

  // Na WebView sem múltiplas janelas, o window.open devolve a própria janela do App. O loginPopup do MSAL a usaria
  // como popup, e o document.write do conectarFracttal (campo.html) apagaria a tela do App.
  var HOSTS_LOGIN = ['login.microsoftonline.com', 'login.live.com', 'login.windows.net'];
  var ESPERA_JANELA_MS = 1000;
  var ID_CAMADA = 'gc-casca-aviso';

  // O endereço, como a página o daria a uma aba: relativo à página do App. null se não der para ler.
  function lerEndereco(win, url) {
    if (url === undefined || url === null || typeof win.URL !== 'function') return null;
    var base;
    try { base = win.location && win.location.href; } catch (e) { base = undefined; }
    try { return new win.URL(String(url), base || undefined); } catch (e) { return null; }
  }

  function semEndereco(url) {
    if (url === undefined || url === null) return true;
    var s = String(url);
    return s === '' || s === 'about:blank';
  }

  // O nome do popup do MSAL começa com `msal.` (msal.<clientId>.<escopos>...), e o loginPopup o abre com
  // 'about:blank'. Com null, o MSAL dá empty_window_error, e o campo.html cai no loginRedirect.
  function ehLogin(win, url, nome) {
    if (typeof nome === 'string' && nome.indexOf('msal') === 0) return true;
    var u = lerEndereco(win, url);
    return u !== null && HOSTS_LOGIN.indexOf(u.hostname.toLowerCase()) >= 0;
  }

  // O endereço absoluto que vai ao nativo (ele o abre numa Custom Tab), ou null se não for http nem https.
  function enderecoDeFora(win, url) {
    if (typeof win.URL !== 'function') {
      var s = String(url);
      return /^https?:\/\//i.test(s) ? s : null;
    }
    var u = lerEndereco(win, url);
    return u !== null && (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : null;
  }

  // A camada por cima do App: o HTML que a página escreveu, num iframe sem permissão nenhuma (sandbox vazio: sem
  // script, sem formulário, sem navegar o App), e o botão Fechar. Estilo só inline, com tudo que importa declarado, para
  // o CSS da página não a desmontar. Cores neutras: véu escuro translúcido, cartão claro (o texto da página é escuro).
  function montarCamada(doc, aoFechar) {
    var velha = doc.getElementById(ID_CAMADA);
    if (velha && velha.parentNode) velha.parentNode.removeChild(velha);

    var raiz = doc.createElement('div');
    raiz.id = ID_CAMADA;
    raiz.setAttribute('role', 'dialog');
    raiz.setAttribute('aria-modal', 'true');
    raiz.setAttribute('aria-label', 'Aviso');
    raiz.setAttribute('style', 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;display:flex;' +
      'align-items:center;justify-content:center;margin:0;padding:16px;box-sizing:border-box;' +
      'background:rgba(0,0,0,0.6)');

    var cartao = doc.createElement('div');
    cartao.setAttribute('style', 'display:flex;flex-direction:column;width:100%;max-width:560px;height:100%;' +
      'max-height:640px;margin:0;padding:0;box-sizing:border-box;overflow:hidden;border-radius:12px;' +
      'background:#ffffff;color:#14181d;box-shadow:0 8px 32px rgba(0,0,0,0.35)');

    var quadro = doc.createElement('iframe');
    // O sandbox antes do srcdoc: as restrições valem já para o primeiro conteúdo.
    quadro.setAttribute('sandbox', '');
    quadro.setAttribute('title', 'Aviso');
    quadro.setAttribute('style', 'display:block;flex:1 1 auto;width:100%;min-height:0;margin:0;padding:0;border:0;' +
      'background:#ffffff');

    var botao = doc.createElement('button');
    botao.setAttribute('type', 'button');
    botao.textContent = 'Fechar';
    botao.setAttribute('style', 'display:block;flex:0 0 auto;width:100%;min-height:52px;margin:0;' +
      'padding:14px 16px;box-sizing:border-box;border:0;border-top:1px solid #e5e7eb;border-radius:0;' +
      'background:#f3f4f6;color:#14181d;font:600 16px/1.2 system-ui,-apple-system,sans-serif;cursor:pointer');
    botao.addEventListener('click', aoFechar);

    cartao.appendChild(quadro);
    cartao.appendChild(botao);
    raiz.appendChild(cartao);
    return { raiz: raiz, quadro: quadro };
  }

  // A janela de mentira do window.open que não é login. Imita uma aba: o document guarda o HTML escrito, e levá-la a
  // um endereço manda {t:'fora', url} ao nativo. Passado ESPERA_JANELA_MS sem endereço e com HTML, é o caso de erro do
  // conectarFracttal (a página escreveu uma explicação, como "sua sessão da Microsoft expirou"): a camada a mostra. Com
  // a rede lenta, a camada pode aparecer antes, com o "Abrindo o Fracttal…"; o que a página escrever depois troca o
  // conteúdo, e o endereço que chegar depois tira a camada. O Fechar só tira a camada: a explicação que vier depois a
  // traz de volta, porque é ela que diz ao técnico o que fazer.
  function criarJanelaDeMentira(ctx, urlInicial) {
    var win = ctx.win;
    var partes = [];
    var aberto = false; // o documento aceita escrita sem recomeçar (depois do close, um write recomeça, como no navegador)
    var navegou = false;
    var prazoVencido = false;
    var ultimaUrl = 'about:blank';
    var camada = null;
    var janela = { closed: false };

    // Cada entrada da página passa por aqui: um erro nosso nunca sobe para ela.
    function seguro(onde, fn) {
      return function () {
        try { return fn.apply(this, arguments); } catch (e) { ctx.falhou(onde, e); return undefined; }
      };
    }

    function tirarCamada() {
      if (camada && camada.raiz.parentNode) camada.raiz.parentNode.removeChild(camada.raiz);
      camada = null;
    }

    function mostrar() {
      var html = partes.join('');
      if (!prazoVencido || navegou || janela.closed || html === '') return;
      var doc = win.document;
      if (!camada) {
        camada = montarCamada(doc, seguro('camada', tirarCamada));
        (doc.body || doc.documentElement).appendChild(camada.raiz);
      }
      camada.quadro.setAttribute('srcdoc', html);
    }

    function irPara(url) {
      var destino = enderecoDeFora(win, url);
      if (destino === null) {
        ctx.falhou('fora', new Error('endereço que não é http nem https: não abre fora'));
        return;
      }
      navegou = true;
      ultimaUrl = destino;
      tirarCamada();
      ctx.enviar({ t: 'fora', url: destino }, 'fora');
    }

    function escrever(args, fimDeLinha) {
      if (!aberto) { partes = []; aberto = true; }
      for (var i = 0; i < args.length; i++) partes.push(String(args[i]));
      if (fimDeLinha) partes.push('\n');
      mostrar();
    }

    var documento = {};
    documento.open = seguro('document.open', function () { partes = []; aberto = true; return documento; });
    documento.write = seguro('document.write', function () { escrever(arguments, false); });
    documento.writeln = seguro('document.writeln', function () { escrever(arguments, true); });
    documento.close = seguro('document.close', function () { aberto = false; mostrar(); });

    var localizacao = {
      assign: seguro('location.assign', irPara),
      replace: seguro('location.replace', irPara),
      toString: function () { return ultimaUrl; },
    };
    Object.defineProperty(localizacao, 'href', {
      enumerable: true,
      get: function () { return ultimaUrl; },
      set: seguro('location.href', irPara),
    });

    janela.document = documento;
    janela.close = seguro('close', function () { janela.closed = true; tirarCamada(); });
    Object.defineProperty(janela, 'location', {
      enumerable: true,
      get: function () { return localizacao; },
      set: seguro('location', irPara),
    });

    if (!semEndereco(urlInicial)) irPara(urlInicial);
    if (!navegou) {
      win.setTimeout(seguro('janela', function () { prazoVencido = true; mostrar(); }), ESPERA_JANELA_MS);
    }
    return janela;
  }

  function instalarJanela(ctx) {
    var win = ctx.win;
    win.open = function open(url, nome) {
      try {
        if (ehLogin(win, url, nome)) return null;
        return criarJanelaDeMentira(ctx, url);
      } catch (e) {
        // Um erro nosso: o null é o que a página já trata (o campo.html navega a própria aba, e o MSAL cai no redirect).
        ctx.falhou('open', e);
        return null;
      }
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 7. O voltar do Android
  // ---------------------------------------------------------------------------------------------------------------

  // O Capacitor 8.5.3 não trata o voltar, e o campo.html não põe nada no histórico ao abrir uma camada (nem pushState,
  // nem <dialog>, nem popover): o gesto tirava o técnico do app no meio da OS. O nativo (um OnBackPressedCallback)
  // pergunta à página por window.__gcCascaVoltar(): ela decide NA HORA qual é a camada de cima e devolve true (o nativo
  // não faz mais nada), e a fecha no tempo seguinte (setTimeout 0), pelo mesmo botão ou função que o técnico usaria,
  // para um confirm() da página (o da Ronda com pendência) não segurar a resposta. Sem nada aberto devolve false, e o
  // nativo manda o app para o fundo (nunca o fecha). Um nome que o site trocou faz a camada não ser achada, ou a função
  // dela faltar: devolve false (só minimiza, como antes), nunca fecha a camada de baixo no lugar da de cima. Os nomes
  // vêm todos do VOLTAR (seção 1), que o contrato com o site confere. Se o site um dia adotar o histórico (pushState ao
  // abrir uma camada), esta seção sai: o nativo passa ao goBack(), senão a mesma camada fecha duas vezes.

  // O voltar consumido sem fazer nada: as esperas que travam a tela (o chamado sendo aberto, o GPS exigido, a sonda da
  // câmera) são de propósito sem saída, ou a única saída envia algo.
  var CONSUMIR = {};

  // A camada de cima: null (Tarefas, sem nada aberto) ou { acao, ocupa, ronda, rondaSemEtapa }. `acao` é como fechá-la:
  // uma função (que roda no tempo seguinte), CONSUMIR, ou null (o jeito de fechar sumiu). `ocupa` diz se ela segura o
  // técnico, e é o que a abertura da OS pelo toque (seção 9) pergunta, sem fechar nada (regra do dono, 18/10/2026:
  // "Continua no preenchimento de OS ou ronda, a da notificação fica pendente"): toda camada de 1 a 9 ocupa, mesmo a que
  // o voltar não saberia fechar, e também o serviço aberto da Zeladoria (o .zl-volta, que o site só desenha dentro de um
  // serviço: é preenchimento, como a OS) e a Ronda numa etapa (o .rd-voltar), esta marcada com `ronda: true`, porque só
  // segura com a ronda começada, e quem sabe disso pelo critério do site é a seção 9. Outra aba sem nada aberto nela não
  // ocupa (a lista dos serviços da Zeladoria inclusive); a Ronda sem etapa vem marcada com `rondaSemEtapa: true`, porque na
  // entrada do site ela pode ser a Ronda que a restauração da tela reabriu e que ainda abre pela rede (seção 9). A ordem é
  // a do z-index do campo.html, de cima para baixo. A lista é uma só para as duas seções: a camada que o site acrescentar
  // entra aqui e vale para o voltar e para o toque juntos.
  function camadaDeCima(ctx) {
    var win = ctx.win;
    var doc = win.document;
    if (!doc || typeof doc.getElementById !== 'function') return null;
    function porId(id) { return doc.getElementById(id); }
    function temClasse(el, classe) { return !!el && !!el.classList && el.classList.contains(classe); }
    function aberta(el) { return temClasse(el, VOLTAR.classe.aberta); }
    function ativa(el) { return temClasse(el, VOLTAR.classe.abaAtiva); }
    function dentro(el, classe) { return el ? el.querySelector('.' + classe) : null; }
    function clicar(el) { return function () { el.click(); }; }
    function funcao(nome) {
      var f = win[nome];
      return typeof f === 'function' ? f : null;
    }
    function chamar(nome, args) {
      var f = funcao(nome);
      return f ? function () { return f.apply(win, args || []); } : null;
    }
    function botaoOu(botao, alternativa) { return botao ? clicar(botao) : alternativa; }
    function camadaAberta(acao) { return { acao: acao, ocupa: true }; }
    function outraAba(acao) { return { acao: acao, ocupa: false }; }
    var irParaTarefas = chamar(VOLTAR.funcao.aba, [VOLTAR.abaInicial]);

    // 1. A camada da própria casca (o aviso do Fracttal, seção 6), por cima de tudo: o Fechar dela.
    var camada = porId(ID_CAMADA);
    if (camada) {
      var fecharCamada = camada.querySelector('button');
      if (fecharCamada) return camadaAberta(clicar(fecharCamada));
      return camadaAberta(function () { if (camada.parentNode) camada.parentNode.removeChild(camada); });
    }
    // 2. A foto ampliada (z 9999): a última aberta é a de cima; o clique dela fecha e devolve o objectURL.
    var fotos = doc.querySelectorAll('.' + VOLTAR.classe.foto);
    if (fotos.length) return camadaAberta(clicar(fotos[fotos.length - 1]));
    // 3. A câmera do App (z 1500; o elemento só existe aberta): o Voltar dela. As fotos já tiradas seguem na fila.
    var camera = porId(VOLTAR.id.camera);
    if (camera) return camadaAberta(botaoOu(dentro(camera, VOLTAR.classe.cameraVolta), chamar(VOLTAR.funcao.camera)));
    // 4. As esperas que travam a tela (z 560 e 1500).
    if (porId(VOLTAR.id.esperaChamado) || porId(VOLTAR.id.exigeGps) || aberta(porId(VOLTAR.id.sonda))) {
      return camadaAberta(CONSUMIR);
    }
    // 5. A APR (z 555). O botão de fechar dela fecha sem salvar o rascunho (ele espera 300 ms, e o aprFechar zera a
    //    APR antes): aqui o rascunho é salvo primeiro, e a APR só é fechada se ainda estiver aberta. O rascunho que
    //    falha não segura o voltar (é o que o botão de fechar faria).
    if (aberta(porId(VOLTAR.id.apr))) {
      var aprFechar = funcao(VOLTAR.funcao.aprFechar);
      if (!aprFechar) return camadaAberta(null);
      var aprSalvar = funcao(VOLTAR.funcao.aprSalvar);
      return camadaAberta(function () {
        var salvo;
        try { salvo = aprSalvar ? aprSalvar.call(win) : undefined; } catch (e) { salvo = Promise.reject(e); }
        return Promise.resolve(salvo).then(null, function (e) { ctx.falhou('voltar', e); }).then(function () {
          if (aberta(porId(VOLTAR.id.apr))) aprFechar.call(win);
        });
      });
    }
    // 6. Os Extintores (z 545): o voltar da subtela (da conferência para a lista, da lista para fora).
    var extintores = porId(VOLTAR.id.extintores);
    if (aberta(extintores)) {
      return camadaAberta(botaoOu(dentro(extintores, VOLTAR.classe.extintoresVolta), chamar(VOLTAR.funcao.extintores)));
    }
    // 7. As folhas de baixo de z 520. O Concluir (#sheet) tinha substituído a OS (o abrirFechamentoTask a fecha): o
    //    fecharSheet salva o rascunho, e a OS volta, com a tarefa em foco.
    if (aberta(porId(VOLTAR.id.fora))) return camadaAberta(chamar(VOLTAR.funcao.fora));
    if (aberta(porId(VOLTAR.id.ver))) return camadaAberta(chamar(VOLTAR.funcao.ver));
    if (aberta(porId(VOLTAR.id.fechamento))) {
      var fecharSheet = funcao(VOLTAR.funcao.fechamento);
      if (!fecharSheet) return camadaAberta(null);
      var abrirOs = funcao(VOLTAR.funcao.abrirOs);
      return camadaAberta(function () {
        var tarefa = tarefaDoFechamento(win); // antes do fecharSheet, que a solta
        fecharSheet.call(win);
        if (tarefa && abrirOs && tarefa.osRef !== undefined && tarefa.osRef !== null) {
          abrirOs.call(win, tarefa.osRef, tarefa.tid);
        }
      });
    }
    if (aberta(porId(VOLTAR.id.feedback))) return camadaAberta(chamar(VOLTAR.funcao.feedback));
    // 8. A OS (z 500), e também a Pausa e os avisos que reaproveitam o #modal: o botão do #m-body já é o passo anterior
    //    (o Cancelar da Pausa volta para a OS).
    if (aberta(porId(VOLTAR.id.os))) {
      return camadaAberta(botaoOu(dentro(porId(VOLTAR.id.corpoDaOs), VOLTAR.classe.fecharOs), chamar(VOLTAR.funcao.os)));
    }
    // 9. O menu do usuário.
    if (aberta(porId(VOLTAR.id.menu))) return camadaAberta(chamar(VOLTAR.funcao.menu));
    // 10. As abas: a Ronda e a Zeladoria pelo voltar delas (o da Ronda pede confirmação com pendência); fora de uma
    //     tela interna, e nas outras abas, para Tarefas. A Ronda numa etapa (o .rd-voltar dela) e o serviço aberto da
    //     Zeladoria (o .zl-volta) seguram o técnico como uma camada; a Ronda sem etapa (sem o checklist, ou a de hoje
    //     já finalizada) e a lista dos serviços, não.
    var ronda = porId(VOLTAR.id.ronda);
    if (ativa(ronda)) {
      var rondaNumaEtapa = dentro(ronda, VOLTAR.classe.rondaVolta);
      if (rondaNumaEtapa) return { acao: clicar(rondaNumaEtapa), ocupa: true, ronda: true };
      return { acao: irParaTarefas, ocupa: false, rondaSemEtapa: true };
    }
    var zeladoria = porId(VOLTAR.id.zeladoria);
    if (ativa(zeladoria)) {
      var servicoAberto = dentro(zeladoria, VOLTAR.classe.zeladoriaVolta);
      return servicoAberto ? camadaAberta(clicar(servicoAberto)) : outraAba(irParaTarefas);
    }
    if (ativa(porId(VOLTAR.id.sincronizacao)) || ativa(porId(VOLTAR.id.conquistas)) ||
        ativa(porId(VOLTAR.id.acompanhamento))) return outraAba(irParaTarefas);
    // 11. Tarefas, sem nada aberto.
    return null;
  }

  // Como o voltar fecha a camada de cima: uma função, CONSUMIR, ou null (nada aberto, ou o jeito de fechar sumiu).
  function decidirVoltar(ctx) {
    var cima = camadaDeCima(ctx);
    return cima ? cima.acao : null;
  }

  // A tarefa do Concluir. O `let` de topo do campo.html não vira propriedade da janela, mas todo script clássico da
  // página o enxerga pelo nome (o ambiente léxico global é um só, e este script também roda nele). Lido com typeof
  // dentro de try: antes da declaração dele (a zona morta), até o typeof lança.
  function tarefaDoFechamento(win) {
    var naJanela = win[VOLTAR.global.tarefaDoFechamento];
    if (naJanela) return naJanela;
    try {
      return typeof sheetTask !== 'undefined' ? sheetTask : null;
    } catch (e) {
      return null;
    }
  }

  function instalarVoltar(ctx) {
    var win = ctx.win;
    // Guardado agora, atado à janela, como no espelho do localStorage.
    var agendar = win.setTimeout.bind(win);
    function voltar() {
      try {
        var acao = decidirVoltar(ctx);
        if (acao === null) return false;
        if (acao !== CONSUMIR) {
          agendar(function () {
            try {
              var r = acao();
              if (r && typeof r.then === 'function') r.then(null, function (e) { ctx.falhou('voltar', e); });
            } catch (e) {
              ctx.falhou('voltar', e);
            }
          }, 0);
        }
        return true;
      } catch (e) {
        ctx.falhou('voltar', e);
        return false;
      }
    }
    // Não enumerável: o que da página varre a janela não a vê.
    Object.defineProperty(win, '__gcCascaVoltar', { value: voltar, enumerable: false, configurable: true, writable: false });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 8. O registro do aparelho para as notificações (spec 2026-10-18, seção 4.2)
  // ---------------------------------------------------------------------------------------------------------------

  // O servidor do App de Campo manda os resumos e as emergências pelo Firebase ao token deste aparelho, e precisa saber
  // de quem ele é. Quem registra é a PRÓPRIA página, com o Bearer dela (o getTokenMW), como em toda chamada ao servidor:
  // o nativo nunca vê token da Microsoft, e o script não guarda o Bearer (pede na hora a cada chamada). A conversa com o
  // nativo:
  //   script -> nativo: {t:'pushPedirToken'}, 5 s depois do load (a página já definiu o que esta seção usa, e a carga
  //                     já terminou), e de novo quando o token veio null (abaixo);
  //   nativo -> script: {t:'pushToken', token (null: sem Firebase, ou o token ainda não saiu), versao, avisos}, a
  //                     resposta, que também chega SOZINHA a qualquer hora (o token renovado com a página viva, a volta
  //                     ao app com os avisos ligados de novo); `avisos` é false com as notificações do app desligadas ou
  //                     o canal das emergências bloqueado (ausente, do nativo antigo, vale true);
  //   script -> nativo: {t:'pushRegistrado'} quando o servidor aceitou o registro (2xx), e {t:'pushSaiu'} no Sair.
  // As rotas (da sessão "App de campo"): POST {MIDDLEWARE_URL}/push/registrar {token, aparelho:'android',
  // app:'NexusField/<versao>'} e POST {MIDDLEWARE_URL}/push/esquecer {token}, as duas com o Bearer da página; o endereço
  // sem a barra do fim, como a página faz em toda chamada.
  //
  // UM REGISTRO POR TOKEN EM CADA CARGA, SEM ATALHO: toda carga registra, depois do login, com o Bearer da conta de agora,
  // e o servidor guarda pelo token (o mesmo registro de novo não muda nada; o de outra conta passa o aparelho a ela). Caso
  // que criou a regra: a primeira versão pulava o registro feito há menos de 7 dias, e o "já registrado" não sabia de QUEM:
  // o técnico que trocava de conta sem o Sair seguia recebendo no e-mail anterior, e depois do Sair o aparelho ficava sem
  // aviso por até 7 dias. O custo é uma chamada ao servidor do App de Campo por abertura (não ao Fracttal). Um token
  // DIFERENTE do de agora, que o nativo mande depois, registra de novo, uma vez; o mesmo token, não. E só registra com os
  // avisos ligados: senão o servidor contaria um aparelho que não mostra nada.
  //
  // "LOGADO" É A TELA DO APP NA FRENTE (#s-app.on, ver appNaTela), não "o getTokenMW devolveu algo". Caso: o aparelho
  // dividido; A não saiu; B toca em Entrar e volta do login. Até o site fixar a conta de B (o setActiveAccount, logo antes
  // de ligar a tela do App), o MSAL guarda A como ativa, e com 4G fraco isso passa dos 5 s: o registro e o /me saíam com
  // A (as emergências de A na mão de B, e os atalhos de Admin de A para B). Na tela de login com conta em cache, o mesmo.
  // Antes da tela do App, o registro, o /me e o teste dos avisos esperam por ela (o MutationObserver na classe do
  // #s-app; sem ele, uma consulta de 1 s por 3 minutos), além do online e da volta ao app.
  //
  // Sem laço e sem nada na tela:
  //   - o token null: pede de novo no próximo online ou na volta ao app, no máximo uma vez a cada 10 minutos (a primeira
  //     abertura sem sinal: o SDK do Firebase só obtém o token quando a rede volta);
  //   - a tela do App na frente e o Bearer null (a entrada sem sinal, a sessão vencida): o próximo online ou a volta ao app;
  //   - 404: a rota ainda não está no ar; não tenta mais nesta carga;
  //   - sem rede (o pedido que falhou com o aparelho fora do ar): tenta no próximo `online`, no máximo uma vez a cada 10
  //     minutos (o online que chega dentro da espera tenta quando ela acaba);
  //   - com a rede de pé (o servidor respondeu outro erro, como o 5xx, ou o pedido falhou com o aparelho no ar: o tempo
  //     esgotado): também na volta ao app, com a mesma espera. Caso que criou a regra: o online não vem para quem nunca
  //     perdeu a rede, e o registro que deu 503 ou esgotou o tempo ficava sem nova tentativa até a carga seguinte;
  //   - a carga seguinte pede o token e registra de novo.
  //
  // O "SAIR" (o aparelho dividido entre técnicos), embrulhado:
  //   - primeiro o nativo fica sabendo ({t:'pushSaiu'}, com token ou sem): ele cala as notificações até o próximo
  //     registro e apaga o token do Firebase. É o que segura o Sair sem rede, com o servidor fora ou com a sessão vencida,
  //     quando o esquecer não chega ao servidor (o aparelho seguia recebendo os avisos de quem saiu);
  //   - os atalhos de teste saem ({t:'pushAdmin', admin:false}) e a OS pendente do toque sai (a conta seguinte não recebe
  //     a emergência da anterior);
  //   - o servidor esquece o token por um pedido com keepalive (sobrevive à navegação do logout), e o sair da página roda
  //     assim que o pedido sai, sem esperar a resposta; o teto de 3 s vale para o Bearer que não vem;
  //   - o segundo toque, com o primeiro em curso, devolve a mesma Promise (o segundo logoutRedirect lançava
  //     interaction_in_progress);
  //   - nenhum registro começa depois do Sair nesta carga (o online, o fim da espera ou um token novo mandariam o Bearer de
  //     quem está saindo ao lado do esquecer). A carga seguinte registra.
  // Todo aviso vai como {t:'erro', onde:'push'} com um texto nosso: nunca o token, o Bearer nem o texto do erro (a
  // mensagem da rede ou do MSAL pode citar endereço com parâmetro ou a conta).
  //
  // O ATALHO DE TESTE DOS AVISOS (decisão do dono, 18/10/2026: testar as notificações no celular por um botão que só o
  // administrador vê). O botão é um atalho do ícone (toque longo), que o nativo publica e tira: a casca não desenha nada
  // na página e o técnico nunca o vê. Daqui saem duas coisas, com o Bearer da página e com a tela do App na frente:
  //   - o papel da conta: uma vez por carga, 5 s depois do load, sem depender do token do Firebase (o teste manda aos
  //     aparelhos da conta), o GET {MIDDLEWARE_URL}/me; ao nativo vai só {t:'pushAdmin', admin}, true com o papel
  //     'Admin' e false com qualquer outro, erro, 401, resposta torta ou a página sem o que esta seção usa (nunca fica
  //     atalho para quem não é Admin). O e-mail, o nome e o resto do /me ficam na página. O Bearer null espera o login
  //     como o registro; o /me que responder depois do Sair não manda mais nada;
  //   - window.__gcCascaTestarAvisos(canal, pedido), não enumerável, que o nativo roda no toque do atalho: o POST
  //     {MIDDLEWARE_URL}/push/teste {canal}, só com um dos dois canais da emergência (o extra do atalho pode vir de
  //     qualquer app; o nativo já conferiu, e confere-se de novo), e o resultado de volta para o toast: {t:'pushTeste',
  //     ok, status (o HTTP, 'sem login' ou 'erro'), aparelhos (inteiro de 0 ao teto do nativo, ou null: o 200 sem
  //     contagem segue ok, e o nativo decide o texto), pedido}. O `pedido` é o número que o nativo deu ao toque, e volta
  //     igual na aceitação (o que a função devolve) e no resultado: é por ele que o nativo liga a resposta ao toque (a de
  //     um teste não tira a espera do seguinte, e a que chega depois do aviso de falha não dá outro aviso). Um resultado
  //     por pedido aceito, em no máximo 20 s; o recusado (o false) não tem resultado. Na tela de login, espera a tela do
  //     App dentro desse prazo. Quem segura os dois toques seguidos é o nativo, que recebe os toques.
  var ESPERA_PUSH_MS = 5000;
  var INTERVALO_PUSH_MS = 10 * 60 * 1000;
  var PERGUNTAR_SEM_COLETA_MS = 6 * 60 * 60 * 1000;   // a chave da equipe depois do coleta:false (seção 10)
  var PRAZO_ESQUECER_MS = 3000;
  var PRAZO_TESTE_MS = 20000;
  // Sem MutationObserver, a espera da tela do App é uma consulta de 1 s, por 3 minutos (a volta do loginRedirect leva
  // segundos); depois, o online e a volta ao app conferem de novo.
  var CONSULTA_DO_LOGIN_MS = 1000;
  var CONSULTAS_DO_LOGIN = 180;
  var ROTA_REGISTRAR = '/push/registrar';
  var ROTA_ESQUECER = '/push/esquecer';
  var ROTA_ME = '/me';
  var ROTA_TESTE = '/push/teste';
  var PAPEL_ADMIN = 'Admin';
  var CANAIS_DE_TESTE = conjunto(['emergencia', 'emergencia_silenciosa']);
  // A contagem de aparelhos do teste vai até o teto que o nativo aceita (AtalhosDeTeste.APARELHOS_NO_MAXIMO, que o
  // testes/atalho-teste.test.mjs compara com este): acima, a resposta é torta e vai null.
  var APARELHOS_NO_MAXIMO = 10000;
  // O número do pedido do teste, de 1 ao maior int do Java (o contador do nativo).
  var PEDIDO_NO_MAXIMO = 2147483647;
  // A marca do sair já embrulhado: uma propriedade da função, não enumerável.
  var MARCA_SAIR = '__gcCascaSair';

  // O endereço do servidor, sem a barra do fim (como a página faz em toda chamada: com a barra, a casca pedia
  // '…/api//push/registrar', e o 404 parava o registro em silêncio), ou null. A `const` de topo do campo.html não vira
  // propriedade da janela, mas todo script clássico da página a enxerga pelo nome (o ambiente léxico global é um só, e
  // este script também roda nele), como o sheetTask do voltar. Lida com typeof dentro de try: antes da declaração dela (a
  // zona morta), até o typeof lança. Na janela falsa dos testes vem da propriedade.
  function enderecoDoServidor(win) {
    var bruto = win[PUSH.global.middleware];
    if (typeof bruto !== 'string' || !bruto) {
      try {
        bruto = typeof MIDDLEWARE_URL === 'string' ? MIDDLEWARE_URL : null;
      } catch (e) {
        bruto = null;
      }
    }
    var limpo = typeof bruto === 'string' ? bruto.replace(/\/+$/, '') : '';
    return limpo ? limpo : null;
  }

  // A tela do App na frente (#s-app.on): o "logado" da casca. O site só a liga no entrarComIdentidade, depois de fixar no
  // MSAL a conta escolhida; a tela de login, a volta do loginRedirect e o Sair a deixam sem o .on. A página sem o #s-app
  // (o site trocou o id) nunca está "logada" para a casca: nada sai com uma conta que não se sabe de quem é, e o contrato
  // diário avisa. A seção 9 pergunta o mesmo.
  function appNaTela(win) {
    var doc = win.document;
    var el = doc && typeof doc.getElementById === 'function' ? doc.getElementById(PUSH.id.app) : null;
    return !!el && !!el.classList && el.classList.contains(PUSH.classe.naTela);
  }

  // Do erro, só o nome (TypeError, AbortError), que é uma palavra nossa conhecida; o texto dele nunca.
  function nomeDoErro(e) {
    var nome;
    try { nome = e && e.name; } catch (_) { nome = null; }
    return typeof nome === 'string' && /^[A-Za-z]{1,40}$/.test(nome) ? nome : 'erro';
  }

  // O status da resposta (um número), para o aviso.
  function situacao(resposta) {
    return resposta && typeof resposta.status === 'number' ? String(resposta.status) : 'sem status';
  }

  // Os aparelhos que receberam o teste, da resposta do /push/teste: só um inteiro de 0 ao teto, ou null. Do resto da
  // resposta (o que saiu para cada aparelho) nada vai ao nativo.
  function contagemDeAparelhos(dados) {
    var n = dados && typeof dados === 'object' ? dados.aparelhos : null;
    return typeof n === 'number' && isFinite(n) && n >= 0 && n <= APARELHOS_NO_MAXIMO && Math.floor(n) === n ? n : null;
  }

  // A espera entre as tentativas que falharam (a do registro das notificações e a da chave da equipe, seção 10, cada uma
  // com a sua): cada tentativa a recomeça (`recomecar`), e o online ou a volta ao app que chega dentro dela (`depois`)
  // tenta quando ela acaba, uma vez (`retomar`). Sem isso, o online que chegasse na espera se perdia: a rede voltou, e não
  // vem outro.
  function criarEspera(agendar, cancelar, ms, retomar) {
    var timer = null;
    var depois = false;
    return {
      recomecar: function () {
        if (timer !== null) cancelar(timer);
        timer = agendar(function () {
          timer = null;
          if (depois) { depois = false; retomar(); }
        }, ms);
      },
      ativa: function () { return timer !== null; },
      depois: function () { depois = true; },
      parar: function () {
        if (timer !== null) { cancelar(timer); timer = null; }
      },
    };
  }

  function instalarPush(ctx) {
    // A carga parada para pedir o retrato vai ser recarregada pelo nativo: a página nem roda.
    if (ctx.cargaParada) return;
    var win = ctx.win;
    var doc = win.document;
    if (typeof win.addEventListener !== 'function') return;
    // Guardados agora, atados à janela, como no espelho do localStorage.
    var agendar = win.setTimeout.bind(win);
    var cancelar = win.clearTimeout.bind(win);

    var token = null;            // o do Firebase de agora: o último que o nativo mandou
    var versao = '';
    var avisosLigados = true;    // o que o nativo disse dos avisos do app, com o token
    var registrado = null;       // o token que o servidor aceitou nesta carga (2xx)
    var emCurso = false;         // um registro no ar
    var rotaFora = false;        // 404, ou a página sem o que esta seção usa: nada mais de registro nesta carga
    // O que faz tentar de novo: 'token' (o token veio null: pede de novo), 'login' (a tela do App sem Bearer: registra de
    // novo), 'rede' (sem rede: registra de novo no online) ou 'servidor' (o erro com a rede de pé: registra de novo no
    // online e na volta ao app). null é "nada a esperar" (registrado, ou à espera da tela do App, que tem a vigia dela, ou
    // parado). O online e a volta ao app retomam, respeitando a espera de 10 minutos.
    var aguardando = null;
    // A última tentativa tem menos de 10 minutos (ativa); o online que chega nela tenta quando ela acabar (depois).
    var espera = criarEspera(agendar, cancelar, INTERVALO_PUSH_MS, retomar);
    var carregou = false;
    var papel = null;            // o /me desta carga: null (ainda não), 'emCurso', 'semBearer' ou 'feito'
    var saiu = false;            // o Sair foi tocado: nada de registro nem de atalho a partir daqui, nesta carga
    var sairEmCurso = null;      // a Promise do Sair em curso (o segundo toque recebe a mesma)
    var semPecaAvisado = false;  // o aviso da página sem o getTokenMW ou o MIDDLEWARE_URL, uma vez por carga
    var aoEntrar = [];           // o que espera a tela do App
    var pararVigia = null;       // desliga a vigia da tela do App (o observador ou a consulta)

    function avisar(texto) {
      ctx.falhou('push', new Error(texto));
    }

    function avisarAdmin(admin) {
      ctx.enviar({ t: 'pushAdmin', admin: admin === true }, 'push');
    }

    // A página tem o que esta seção usa? Sem o getTokenMW ou sem o endereço do servidor, um aviso por carga.
    function paginaCompleta() {
      if (typeof win[PUSH.funcao.bearer] === 'function' && enderecoDoServidor(win)) return true;
      if (!semPecaAvisado) {
        semPecaAvisado = true;
        avisar('a página não tem o ' + PUSH.funcao.bearer + ' ou o ' + PUSH.global.middleware +
          ': o aparelho não é registrado e os atalhos de teste saem nesta carga');
      }
      return false;
    }

    // --- A espera da tela do App -----------------------------------------------------------------------------------
    // `fn` roda agora, se a tela do App está na frente, ou quando ela vier (uma vez cada).
    function quandoLogado(fn) {
      if (appNaTela(win)) { fn(); return; }
      if (aoEntrar.indexOf(fn) < 0) aoEntrar.push(fn);
      vigiar();
    }
    // A tela do App veio? Roda o que esperava por ela e desliga a vigia.
    function conferirLogin() {
      if (!aoEntrar.length || !appNaTela(win)) return false;
      pararDeVigiar();
      var lista = aoEntrar;
      aoEntrar = [];
      for (var i = 0; i < lista.length; i++) {
        try { lista[i](); } catch (e) { ctx.falhou('push', e); }
      }
      return true;
    }
    function pararDeVigiar() {
      if (!pararVigia) return;
      var parar = pararVigia;
      pararVigia = null;
      try { parar(); } catch (e) { /* a vigia já parou */ }
    }
    function vigiar() {
      if (pararVigia) return;
      var app = doc && typeof doc.getElementById === 'function' ? doc.getElementById(PUSH.id.app) : null;
      var Observador = win.MutationObserver;
      if (app && typeof Observador === 'function') {
        try {
          var observador = new Observador(function () { conferirLogin(); });
          observador.observe(app, { attributes: true, attributeFilter: ['class'] });
          pararVigia = function () { observador.disconnect(); };
          return;
        } catch (e) {
          // O observador que não observa: a consulta, abaixo.
        }
      }
      // Sem o observador (ou sem o #s-app ainda): a consulta curta, com limite.
      var consultas = 0;
      var timer = null;
      var consultar = function () {
        timer = null;
        if (conferirLogin()) return;
        consultas++;
        if (consultas < CONSULTAS_DO_LOGIN) timer = agendar(consultar, CONSULTA_DO_LOGIN_MS);
        else pararVigia = null; // o online e a volta ao app vigiam de novo
      };
      timer = agendar(consultar, CONSULTA_DO_LOGIN_MS);
      pararVigia = function () { if (timer !== null) cancelar(timer); };
    }

    // --- A espera de 10 minutos entre tentativas ------------------------------------------------------------------
    // Cada tentativa (o pedido do token de novo, o registro que falhou) recomeça a espera (espera.recomecar).
    function retomar() {
      if (saiu) return;
      if (aguardando === 'token') pedirTokenDeNovo();
      else if (aguardando === 'login' || aguardando === 'rede' || aguardando === 'servidor') registrar();
    }
    // O online (todas as esperas) e a volta ao app (o token, o login e o erro com a rede de pé; a falta de rede, não: a
    // volta ao app não diz que a rede voltou).
    function aoPoderTentar(peloOnline) {
      if (saiu) return;
      if (aoEntrar.length && !conferirLogin()) vigiar();
      if (aguardando === 'login') { registrar(); return; }
      if (aguardando === 'token' || aguardando === 'servidor' || (aguardando === 'rede' && peloOnline)) {
        if (espera.ativa()) espera.depois();
        else retomar();
      }
    }

    function pedirTokenDeNovo() {
      espera.recomecar();
      ctx.enviar({ t: 'pushPedirToken' }, 'push');
    }

    // --- O papel da conta (GET /me) --------------------------------------------------------------------------------
    // Uma vez por carga, com a tela do App na frente; corre à parte do registro (a falha de um não mexe no outro) e nunca
    // lança.
    function perguntarPapel() {
      if (saiu || papel === 'emCurso' || papel === 'feito') return;
      if (!appNaTela(win)) { quandoLogado(perguntarPapel); return; }
      if (!paginaCompleta()) { papel = 'feito'; avisarAdmin(false); return; }
      papel = 'emCurso';
      pedirBearer().then(function (bearer) {
        if (!bearer) { papel = 'semBearer'; return undefined; }
        papel = 'feito';
        return new Promise(function (ok) {
          ok(win.fetch(enderecoDoServidor(win) + ROTA_ME, {
            method: 'GET',
            headers: { Authorization: 'Bearer ' + bearer },
            gcQuieto: true,
          }));
        }).then(function (resposta) {
          if (!resposta || !resposta.ok) {
            avisar('o papel da conta respondeu ' + situacao(resposta) + ': os atalhos de teste saem');
            return false;
          }
          return resposta.json().then(function (dados) {
            return !!dados && typeof dados === 'object' && dados.papel === PAPEL_ADMIN;
          });
        }).then(null, function (e) {
          avisar('o papel da conta não foi lido (' + nomeDoErro(e) + '): os atalhos de teste saem');
          return false;
        }).then(function (admin) {
          if (!saiu) avisarAdmin(admin);
        });
      }, function (e) {
        // O getTokenMW que lança: não se sabe se é Admin, e o atalho sai.
        papel = 'feito';
        avisar('o papel da conta não foi lido (' + nomeDoErro(e) + '): os atalhos de teste saem');
        if (!saiu) avisarAdmin(false);
      });
    }

    // O Bearer da página agora (o getTokenMW chamado como função de topo), ou null sem login. Nunca lança: a falha
    // sai como Promise rejeitada.
    function pedirBearer() {
      return new Promise(function (ok) { ok(win[PUSH.funcao.bearer]()); })
        .then(function (b) { return typeof b === 'string' && b ? b : null; });
    }

    function postar(rota, bearer, corpo, extra) {
      var opcoes = {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify(corpo),
      };
      for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) opcoes[k] = extra[k];
      return win.fetch(enderecoDoServidor(win) + rota, opcoes);
    }

    // A falha que espera: a próxima tentativa sai no próximo online, e não antes de 10 minutos; com a rede de pé, também na
    // volta ao app.
    function esperarARede(texto, redeDePe) {
      avisar(texto);
      aguardando = redeDePe ? 'servidor' : 'rede';
      espera.recomecar();
    }
    // O aparelho estava no ar quando o pedido falhou (o navigator.onLine da WebView): a falha não foi a falta de rede (o
    // tempo esgotado, a conexão que caiu no meio). Sem como saber, conta como sem rede (espera o online, como antes).
    function aRedeEstaDePe() {
      try {
        return !!win.navigator && win.navigator.onLine === true;
      } catch (e) {
        return false;
      }
    }

    // --- O registro ------------------------------------------------------------------------------------------------
    function registrar() {
      if (saiu || rotaFora || emCurso || !token || !avisosLigados || registrado === token) return;
      if (!paginaCompleta()) { rotaFora = true; return; }
      aguardando = null;
      if (!appNaTela(win)) { quandoLogado(registrar); return; }
      emCurso = true;
      var esteToken = token;
      pedirBearer().then(function (bearer) {
        if (!bearer) { aguardando = 'login'; return undefined; }
        // O Sair veio enquanto o Bearer era pedido: o registro não sai.
        if (saiu) return undefined;
        // O gcQuieto é o do próprio campo.html (v284): a barra de carregamento conta só o que o técnico pediu, e o
        // registro é de fundo.
        return postar(ROTA_REGISTRAR, bearer, { token: esteToken, aparelho: 'android', app: 'NexusField/' + versao },
          { gcQuieto: true }).then(function (resposta) {
          if (resposta && resposta.ok) {
            registrado = esteToken;
            // O nativo solta a marca do Sair (volta a mostrar as notificações). O registro que responde depois do Sair
            // não a solta: a marca é de quem saiu.
            if (!saiu) ctx.enviar({ t: 'pushRegistrado' }, 'push');
            return;
          }
          if (resposta && resposta.status === 404) {
            rotaFora = true;
            avisar('a rota de registro do aparelho ainda não está no ar (404): nada mais nesta carga');
          } else {
            // O servidor respondeu: a rede está de pé.
            esperarARede('o registro do aparelho respondeu ' + situacao(resposta) +
              '; tenta no próximo online ou na volta ao app', !!resposta);
          }
        });
      }).then(null, function (e) {
        var dePe = aRedeEstaDePe();
        esperarARede('o registro do aparelho falhou (' + nomeDoErro(e) + '); tenta no próximo online' +
          (dePe ? ' ou na volta ao app' : ''), dePe);
      }).then(function () {
        emCurso = false;
        // Um token novo chegou com este registro no ar, e este deu certo: o novo registra agora (se este falhou, a espera
        // dele já tenta com o token de agora).
        if (registrado === esteToken && token !== esteToken) registrar();
      });
    }

    // --- O Sair ----------------------------------------------------------------------------------------------------
    // Pede ao servidor que esqueça o token, com o Bearer de agora (antes do logout), por um pedido com keepalive, que
    // sobrevive à navegação. Resolve quando o pedido saiu, deu erro ou passaram 3 s sem o Bearer, o que vier primeiro;
    // nunca rejeita. Ninguém logado: nada a pedir (o servidor não aceitaria), e o pushSaiu já cuidou do aparelho.
    function esquecer(esteToken) {
      return new Promise(function (pronto) {
        var acabou = false;
        var prazo = agendar(function () {
          prazo = null;
          if (acabou) return;
          avisar('o esquecer do aparelho passou de 3 s sem o Bearer: o sair segue');
          terminar();
        }, PRAZO_ESQUECER_MS);
        function terminar() {
          if (acabou) return;
          acabou = true;
          if (prazo !== null) { cancelar(prazo); prazo = null; }
          pronto();
        }
        pedirBearer().then(function (bearer) {
          if (!bearer || !enderecoDoServidor(win)) {
            avisar('o esquecer do aparelho ficou sem login ou sem o endereço: o sair segue');
            return undefined;
          }
          var pedido = postar(ROTA_ESQUECER, bearer, { token: esteToken }, { keepalive: true });
          // O pedido saiu: o sair da página pode navegar já.
          terminar();
          return Promise.resolve(pedido).then(function (resposta) {
            if (!resposta || !resposta.ok) avisar('o esquecer do aparelho respondeu ' + situacao(resposta));
          });
        }).then(null, function (e) {
          avisar('o esquecer do aparelho falhou (' + nomeDoErro(e) + '): o sair segue');
        }).then(terminar);
      });
    }

    // O sair da página é definido depois deste script (que roda antes dela): embrulhado no load. O da página roda com o
    // mesmo this e os mesmos argumentos, e o embrulho devolve o que ele devolver (o erro dele sobe como subiria).
    function embrulharSair() {
      var original = win[PUSH.funcao.sair];
      if (typeof original !== 'function' || original[MARCA_SAIR]) return;
      var embrulho = function () {
        if (sairEmCurso) return sairEmCurso;
        saiu = true;
        aoEntrar = [];
        pararDeVigiar();
        espera.parar();
        ctx.enviar({ t: 'pushSaiu' }, 'push');
        avisarAdmin(false);
        if (typeof ctx.esquecerOsPendente === 'function') {
          try { ctx.esquecerOsPendente(); } catch (e) { ctx.falhou('push', e); }
        }
        var este = this;
        var argumentos = arguments;
        var resultado = token
          ? esquecer(token).then(function () { return original.apply(este, argumentos); })
          : original.apply(este, argumentos);
        if (resultado && typeof resultado.then === 'function') {
          var emCursoAgora = resultado;
          sairEmCurso = emCursoAgora;
          var soltar = function () { if (sairEmCurso === emCursoAgora) sairEmCurso = null; };
          emCursoAgora.then(soltar, soltar);
        }
        return resultado;
      };
      Object.defineProperty(embrulho, MARCA_SAIR, { value: true });
      win[PUSH.funcao.sair] = embrulho;
    }

    ctx.ouvirNativo(function (m) {
      if (!m || typeof m !== 'object' || m.t !== 'pushToken') return;
      if (typeof m.versao === 'string') versao = m.versao;
      // Ausente (o nativo antigo) vale ligado; o resto, só o true.
      avisosLigados = m.avisos === undefined || m.avisos === true;
      if (typeof m.token !== 'string' || !m.token) {
        // Sem token (o Firebase não configurado, ou o token ainda não saiu): pede de novo depois, se ainda não há um.
        if (token === null && !saiu) {
          aguardando = 'token';
          if (!espera.ativa()) espera.recomecar();
        }
        return;
      }
      token = m.token;
      if (aguardando === 'token') aguardando = null;
      registrar();
    });

    win.addEventListener('load', function () {
      if (carregou) return;
      carregou = true;
      try { embrulharSair(); } catch (e) { avisar('o sair da página não foi embrulhado (' + nomeDoErro(e) + ')'); }
      agendar(function () {
        if (saiu) return;
        ctx.enviar({ t: 'pushPedirToken' }, 'push');
        perguntarPapel();
      }, ESPERA_PUSH_MS);
    });

    win.addEventListener('online', function () {
      aoPoderTentar(true);
      if (papel === 'semBearer') perguntarPapel();
    });

    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', function () {
        if (doc.visibilityState !== 'visible') return;
        aoPoderTentar(false);
        if (papel === 'semBearer') perguntarPapel();
      });
    }

    // O teste dos avisos que o atalho do ícone pede (o nativo roda isto quando a página está pronta), com o número do
    // pedido que o nativo deu ao toque. Devolve esse número se o pedido foi aceito (o resultado vai depois, pelo canal,
    // uma vez só e com o mesmo número) e false se o canal não é um dos dois ou o número não é de pedido; o recusado não
    // tem resultado nenhum (o nativo já deu o aviso de falha pelo false). Não depende do token do Firebase: o servidor
    // manda aos aparelhos da conta, este ou os outros.
    function testarAvisos(canal, pedido) {
      var respondeu = false;
      var prazo = null;
      try {
        if (typeof canal !== 'string' || !CANAIS_DE_TESTE.has(canal)) return false;
        if (typeof pedido !== 'number' || !isFinite(pedido) || pedido < 1 || pedido > PEDIDO_NO_MAXIMO ||
            Math.floor(pedido) !== pedido) return false;
        var esperandoLogin = false;
        var responder = function (ok, status, aparelhos) {
          if (respondeu) return;
          respondeu = true;
          if (prazo !== null) { cancelar(prazo); prazo = null; }
          ctx.enviar({ t: 'pushTeste', ok: ok, status: status, aparelhos: aparelhos, pedido: pedido }, 'push');
        };
        prazo = agendar(function () {
          prazo = null;
          responder(false, esperandoLogin ? 'sem login' : 'erro', null);
        }, PRAZO_TESTE_MS);
        if (typeof win[PUSH.funcao.bearer] !== 'function' || !enderecoDoServidor(win)) {
          responder(false, 'erro', null);
          return pedido;
        }
        var testar = function () {
          esperandoLogin = false;
          if (respondeu) return;
          pedirBearer().then(function (bearer) {
            if (!bearer) { responder(false, 'sem login', null); return undefined; }
            return postar(ROTA_TESTE, bearer, { canal: canal }, { gcQuieto: true }).then(function (resposta) {
              var status = resposta && typeof resposta.status === 'number' ? resposta.status : 'erro';
              if (!resposta || !resposta.ok) { responder(false, status, null); return undefined; }
              // O 200 com o corpo que não se lê ainda foi enviado: vai sem a contagem.
              return new Promise(function (ok) { ok(resposta.json()); }).then(contagemDeAparelhos, function () { return null; })
                .then(function (aparelhos) { responder(true, status, aparelhos); });
            });
          }).then(null, function () { responder(false, 'erro', null); });
        };
        if (appNaTela(win)) {
          testar();
        } else {
          // A tela de login (a volta do loginRedirect): o teste espera a tela do App, dentro do prazo.
          esperandoLogin = true;
          quandoLogado(testar);
        }
        return pedido;
      } catch (e) {
        // Recusado: nada vai depois (nem o prazo, nem uma resposta atrasada), porque o nativo dá o aviso de falha agora.
        respondeu = true;
        if (prazo !== null) cancelar(prazo);
        ctx.falhou('push', e);
        return false;
      }
    }
    // Não enumerável: o que da página varre a janela não a vê.
    Object.defineProperty(win, '__gcCascaTestarAvisos', {
      value: testarAvisos, enumerable: false, configurable: true, writable: false,
    });

    // A seção 10 (a chave da equipe) roda aqui dentro, com a espera da tela do App, o Bearer e o Sair desta seção, sem
    // cópia: o "logado" e o Sair são um só para as duas.
    tentar(ctx, 'equipe', function () {
      instalarEquipe(ctx, { quandoLogado: quandoLogado, pedirBearer: pedirBearer, saiu: function () { return saiu; } });
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 9. Abrir a OS pelo toque na notificação (spec 2026-10-18, seção 4.2, "Ao tocar")
  // ---------------------------------------------------------------------------------------------------------------

  // O toque numa emergência com OS abre o app com o número no Intent, e o nativo, com a página do App carregada e 1,5 s
  // de folga para ela montar a tela, roda window.__gcCascaAbrirOS('<os>'), e repete a cada carga da /api/app até ouvir
  // {t:'osAberta', os} (o renderer que morre e o app fechado não perdem a emergência). A página não abre OS pelo endereço
  // nem expõe função para isso; o que ela tem é a busca por OS: o campo #busca-os, que a cada digitação chama
  // setBusca(valor), procura em todas as semanas que o App já baixou e, se o número não está na fila, pergunta ao
  // Fracttal ao vivo (a OS que é do técnico e está aberta entra como avulsa). É o que o técnico faria à mão, com os nomes
  // do ABRIR_OS (seção 1), que o contrato diário com o site confere.
  //
  // O TOQUE NUNCA INTERROMPE O TÉCNICO (regra do dono, 18/10/2026: "Continua no preenchimento de OS ou ronda, a da
  // notificação fica pendente"). Caso que a criou: na revisão, o toque com o app já aberto numa OS punha a busca na aba
  // Tarefas, por baixo dela, e o técnico não via nada; fechar o que ele preenche para mostrar a outra OS seria pior. Ele
  // está ocupado (ver ocupado):
  //   - fora da tela do App (a de login): toda partida a frio cai nela (online não há entrada automática), e o Entrar vai
  //     ao loginRedirect, que recarrega a página; a busca posta ali, por trás do login, se perdia, e era o caminho mais
  //     comum de quem recebe a notificação com o app fechado;
  //   - com uma camada aberta (a camada de cima da seção 7, a mesma pilha do voltar, perguntada sem fechar nada; o
  //     serviço aberto da Zeladoria inclusive);
  //   - com a Ronda numa etapa E a ronda começada pelo critério do próprio site (ver rondaComecada): o site desenha o
  //     voltar da Ronda em toda etapa, até na Chegada antes de começar, e a aba só aberta segurava a OS;
  //   - NA ENTRADA DO SITE (ver naEntrada): a tela do App vem para a frente ANTES da fila, e quando a fila chega o site
  //     restaura a tela de antes uma vez (o _telaRestaurar: volta à aba anterior ou reabre a folha que estava aberta, o
  //     "Você estava aqui"), por cima do que estiver ali. Caso que criou a regra: o toque com o app fechado, a OS posta na
  //     busca logo depois do Entrar, a folha reaberta por cima dela segundos depois, e o osAberta já tinha tirado da barra
  //     a emergência que o técnico não viu. A entrada termina quando a restauração rodou ou a fila carregou sem nada para
  //     restaurar (os sinais do ABRIR_OS.entrada), ou no teto de 20 s desde que a casca viu a tela do App; e, até o teto,
  //     a Ronda na frente sem etapa ainda está abrindo (a restauração que voltou à Ronda espera a conta do Fracttal e o
  //     checklist pela rede, e a aba fica sem etapa até lá). A OS que chega com o App já em uso não espera entrada nenhuma.
  // Então:
  //   - livre: vai à aba Tarefas pelo setTab da página (só se estiver noutra aba), preenche o #busca-os ANTES do setBusca
  //     (a ordem do phTrazer do site, v284: o setBusca recebe o valor por argumento e não escreve no campo; sem isso a
  //     lista ficaria filtrada com a caixa de busca vazia) e busca. Devolve 'aberta'. O nativo só ouve o osAberta depois
  //     da conferência de 1,5 s (ver conferirAbertura): a OS à vista, na aba Tarefas sem nada por cima e com o número no
  //     campo; sem isso, ela volta a pendente.
  //     Toda entrega é um pedido novo, mesmo a de uma OS já mostrada nesta carga (ele toca de novo; o Testar avisos manda
  //     sempre a mesma OS): livre, ela volta à busca; ocupado, fica pendente. Caso que criou a regra: a página guardava as
  //     OS abertas na carga e devolvia 'aberta' sem fazer nada, e o osAberta tirava da barra uma emergência que ninguém
  //     viu. A busca repetida não pesa: o site guarda, na carga, a resposta da busca ao vivo de cada número e não pergunta
  //     ao Fracttal de novo (v287); e o ocupado já impede que ela vá por baixo da OS que ele abriu depois;
  //   - ocupado: nada é fechado e nenhuma aba é trocada. A OS fica PENDENTE no sessionStorage (SESSAO_OS_PENDENTE, com o
  //     dia), e uma conferência a cada 2 s, que só existe enquanto houver pendência, a abre como acima assim que ele
  //     ficar livre. Devolve 'pendente'. A pendência vale só no dia em que chegou (a emergência de ontem não é o que ele
  //     precisa ver ao voltar ao app hoje) e atravessa as recargas da mesma partida (a volta do loginRedirect, o "Tentar
  //     de novo"): a carga nova acha a pendência e retoma a conferência. A OS nova substitui a pendente: a última
  //     emergência vence. Sem onde guardar (o sessionStorage cheio ou negado), a pendência fica numa variável da página,
  //     até a recarga, e a gravação que falha apaga a velha antes, para a última vencer assim mesmo. Sem tela nova: a
  //     notificação já foi o aviso. O Sair da seção 8 a apaga (ctx.esquecerOsPendente): a OS do técnico que saiu não abre
  //     para o que entra;
  //   - false quando não pôde: o número que não é de OS, a página sem o campo ou sem o setBusca (uma versão do site que
  //     trocou os nomes, ou a página ainda montando). Isso não é erro da casca, e nada vai ao nativo (ele entrega de novo
  //     na carga seguinte). Só o setBusca (ou o setTab) que lança vai ao nativo, como `abrirOS`, e sem devolver a exceção
  //     a quem chamou (o evaluateJavascript do nativo não a trataria); a pendente que lança na conferência sai da
  //     pendência, para o erro não se repetir a cada 2 s.
  //
  // O número é conferido AQUI de novo, mesmo o nativo (Notificacoes.osValida) já o tendo validado: o extra do Intent pode
  // vir de fora, e esta função monta uma busca na tela do técnico. De 1 a 12 dígitos ASCII, escritos como [0-9] para não
  // depender de como o motor trata o \d, e só texto. A pendência lida do sessionStorage passa pela mesma conferência.
  var OS_DO_TOQUE = /^[0-9]{1,12}$/;
  var SESSAO_OS_PENDENTE = 'gc_casca_os_pendente';
  var CONFERENCIA_MS = 2000;
  // O teto da espera da entrada do site, desde que a casca viu a tela do App, e a conferência de que a OS posta na busca
  // ficou à vista.
  var TETO_DA_ENTRADA_MS = 20000;
  var CONFERENCIA_DA_ABERTURA_MS = 1500;

  // O dia de hoje no relógio do aparelho (AAAA-MM-DD, na hora local: a emergência das 23 h é de hoje, não de amanhã em
  // UTC). Pelo Date da janela, como o setTimeout dela: o teste para o relógio num dia.
  function diaDeHoje(win) {
    var d = new (win.Date || Date)();
    function dois(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + dois(d.getMonth() + 1) + '-' + dois(d.getDate());
  }

  // O rascunho da ronda do site: { lido, valor }. O `let` de topo do campo.html não vira propriedade da janela, mas todo
  // script clássico da página o enxerga pelo nome, como o sheetTask do voltar. Lido com typeof dentro de try: antes da
  // declaração dele (a zona morta), até o typeof lança. Na janela falsa dos testes vem da propriedade. `lido` false quer
  // dizer que a casca não tem como saber (o site trocou o nome).
  function rondaDoSite(win) {
    if (Object.prototype.hasOwnProperty.call(win, ABRIR_OS.ronda.global)) {
      return { lido: true, valor: win[ABRIR_OS.ronda.global] };
    }
    try {
      return typeof RONDA !== 'undefined' ? { lido: true, valor: RONDA } : { lido: false, valor: null };
    } catch (e) {
      return { lido: false, valor: null };
    }
  }

  // A ronda começou, pelo critério do voltar da Ronda no site (o `comecou` do rdVoltar, v284): a usina escolhida, uma
  // resposta ou um disperso, e não finalizada no servidor. O rascunho nulo é a ronda que nem abriu nesta carga. Sem como
  // ler o rascunho, vale a regra de antes (a Ronda numa etapa segura), pelo lado de não interromper.
  function rondaComecada(win) {
    var lida = rondaDoSite(win);
    if (!lida.lido) return true;
    var r = lida.valor;
    if (!r || typeof r !== 'object') return false;
    if (r[ABRIR_OS.ronda.finalizada]) return false;
    function temItens(o) { return !!o && typeof o === 'object' && Object.keys(o).length > 0; }
    return !!r[ABRIR_OS.ronda.usina] || temItens(r[ABRIR_OS.ronda.respostas]) || temItens(r[ABRIR_OS.ronda.dispersos]);
  }

  // A entrada do site terminou, pelo que a própria página diz dela (ver ABRIR_OS.entrada): a restauração da tela rodou, ou
  // a fila terminou de carregar (com a fila vazia não há o que restaurar). Os dois `let` de topo do campo.html não viram
  // propriedade da janela: lidos pelo nome, com typeof dentro de try (antes da declaração, a zona morta), como o RONDA. Na
  // janela falsa dos testes vêm da propriedade. Sem como ler nenhum dos dois (o site trocou os nomes), a entrada só
  // termina no teto, e o contrato diário avisa.
  function entradaDoSiteTerminou(win) {
    var E = ABRIR_OS.entrada;
    var restaurada = false;
    if (Object.prototype.hasOwnProperty.call(win, E.restaurada)) {
      restaurada = win[E.restaurada] === true;
    } else {
      try { restaurada = typeof _telaRestaurada !== 'undefined' && _telaRestaurada === true; } catch (e) { restaurada = false; }
    }
    if (restaurada) return true;
    if (Object.prototype.hasOwnProperty.call(win, E.filaCarregada)) return !!win[E.filaCarregada];
    try { return typeof pollTimer !== 'undefined' && !!pollTimer; } catch (e) { return false; }
  }

  function instalarAbrirOS(ctx) {
    var win = ctx.win;
    // Guardados agora, atados à janela, como no voltar.
    var agendar = win.setTimeout.bind(win);
    var cancelar = win.clearTimeout.bind(win);
    var conferencia = null;  // o timer da conferência; só existe enquanto houver pendência
    var naPagina = null;     // a pendência que o sessionStorage não guardou: { os, dia }
    var mostrando = null;    // a OS posta na busca, à espera da conferência de 1,5 s: { os, timer }
    // A entrada do site nesta carga (ver naEntrada): se a casca viu a tela de login, o timer do teto (ligado na primeira
    // vez que ela vê a tela do App numa entrada) e o fim da espera (o teto passou, a OS da entrada ficou à vista, o Sair,
    // ou o App já estava em uso quando a OS chegou).
    var viuOLogin = false;
    var teto = null;
    var semEntrada = false;

    function deHoje(p) {
      return !!p && typeof p === 'object' && typeof p.os === 'string' && OS_DO_TOQUE.test(p.os) && p.dia === diaDeHoje(win);
    }
    // A OS pendente de hoje, ou null. O que não for uma pendência de hoje (de outro dia, torta, com OS que não é número)
    // sai aqui, do sessionStorage ou da variável.
    function lerPendente() {
      if (ctx.ls) {
        var texto = lerSessao(ctx.ls, SESSAO_OS_PENDENTE);
        if (texto !== null) {
          var p = null;
          try { p = JSON.parse(texto); } catch (e) { p = null; }
          if (deHoje(p)) return p.os;
          apagarSessao(ctx.ls, SESSAO_OS_PENDENTE);
        }
      }
      if (naPagina !== null && !deHoje(naPagina)) naPagina = null;
      return naPagina !== null ? naPagina.os : null;
    }
    // Guarda a OS como a pendente, no lugar da que houver. A velha sai antes: se a gravação nova falhar, ela não fica no
    // sessionStorage para vir depois da nova.
    function guardarPendente(os) {
      var p = { os: os, dia: diaDeHoje(win) };
      if (ctx.ls) {
        var texto = JSON.stringify(p);
        apagarSessao(ctx.ls, SESSAO_OS_PENDENTE);
        gravarSessao(ctx.ls, SESSAO_OS_PENDENTE, texto);
        if (lerSessao(ctx.ls, SESSAO_OS_PENDENTE) === texto) { naPagina = null; return; }
      }
      naPagina = p;
    }
    // Sem pendência, sem conferência, e a OS que estava sendo mostrada sai da conferência de 1,5 s (a que vem agora, ou
    // nenhuma, toma o lugar dela: a última vence).
    function esquecerPendente() {
      if (ctx.ls) apagarSessao(ctx.ls, SESSAO_OS_PENDENTE);
      naPagina = null;
      if (conferencia !== null) {
        cancelar(conferencia);
        conferencia = null;
      }
      if (mostrando !== null) {
        cancelar(mostrando.timer);
        mostrando = null;
      }
    }
    function encerrarEntrada() {
      semEntrada = true;
      if (teto !== null) {
        cancelar(teto);
        teto = null;
      }
    }
    // O Sair (seção 8) apaga a pendência e a OS que estava sendo mostrada: nada dela volta a pendente nem vai ao nativo.
    ctx.esquecerOsPendente = function () {
      esquecerPendente();
      encerrarEntrada();
    };
    function conferirDepois() {
      if (conferencia === null) conferencia = agendar(conferir, CONFERENCIA_MS);
    }

    // O campo e a função da busca, ou null (a página sem um deles).
    function pecasDaBusca() {
      var doc = win.document;
      var campo = doc && typeof doc.getElementById === 'function' ? doc.getElementById(ABRIR_OS.id.busca) : null;
      var buscar = win[ABRIR_OS.funcao.buscar];
      return campo && typeof buscar === 'function' ? { campo: campo, buscar: buscar } : null;
    }
    // Ele está ocupado com a camada de cima `cima` (ver o começo da seção).
    function ocupado(cima) {
      if (!appNaTela(win)) {
        viuOLogin = true;
        return true;
      }
      if (naEntrada(cima)) return true;
      if (!cima || !cima.ocupa) return false;
      return cima.ronda ? rondaComecada(win) : true;
    }
    // A entrada do site ainda em curso, com a tela do App na frente (ver o começo da seção): a fila não terminou de
    // carregar, ou a Ronda na frente ainda sem etapa (a que a restauração da tela reabriu espera a rede), até o teto de
    // 20 s desde que a casca viu a tela do App. Uma entrada é a desta carga: a casca viu a tela de login antes, ou a
    // página ainda não terminou a entrada quando a casca viu a tela do App; a OS que chega com o App já em uso não espera.
    function naEntrada(cima) {
      if (semEntrada) return false;
      var terminou = entradaDoSiteTerminou(win);
      if (teto === null) {
        if (terminou && !viuOLogin) {
          semEntrada = true;
          return false;
        }
        teto = agendar(function () {
          teto = null;
          semEntrada = true;
        }, TETO_DA_ENTRADA_MS);
      }
      if (!terminou) return true;
      return !!cima && cima.rondaSemEtapa === true;
    }
    // Com ele livre: a aba Tarefas (quando a camada de cima é outra aba), o número no campo e a busca. O aviso ao nativo
    // espera a conferência de 1,5 s.
    function abrirAgora(os, pecas, cima) {
      var irParaAba = win[ABRIR_OS.funcao.aba];
      if (cima && typeof irParaAba === 'function') irParaAba.call(win, ABRIR_OS.aba);
      pecas.campo.value = os;
      pecas.buscar.call(win, os);
      conferirAbertura(os);
    }
    // A OS posta na busca está à vista: a tela do App na frente, a aba Tarefas sem nada por cima (a camada de cima da
    // seção 7 vazia: nenhuma camada, nenhuma outra aba) e o número no campo.
    function aVista(os) {
      var pecas = pecasDaBusca();
      return appNaTela(win) && !!pecas && pecas.campo.value === os && camadaDeCima(ctx) === null;
    }
    // 1,5 s depois de pôr a OS na busca, confere que ela ficou à vista, e só então avisa o nativo ({t:'osAberta', os}),
    // que tira a emergência da barra e para de repetir a OS a cada carga. Caso que criou a regra: a restauração da tela do
    // site (o _telaRestaurar) voltava à aba anterior ou reabria a folha por cima da busca logo depois, e o osAberta já
    // tinha tirado da barra a emergência que o técnico não viu. Fora da vista, a OS volta a pendente (se outra mais nova
    // não estiver pendente: a última vence), e a conferência de 2 s a põe na busca de novo quando ele ficar livre.
    function conferirAbertura(os) {
      if (mostrando !== null) cancelar(mostrando.timer);
      var esta = { os: os, timer: null };
      mostrando = esta;
      esta.timer = agendar(function () {
        if (mostrando !== esta) return;
        mostrando = null;
        try {
          if (aVista(os)) {
            encerrarEntrada();
            ctx.enviar({ t: 'osAberta', os: os }, 'abrirOS');
            return;
          }
          if (lerPendente() === null) guardarPendente(os);
          conferirDepois();
        } catch (e) {
          ctx.falhou('abrirOS', e);
        }
      }, CONFERENCIA_DA_ABERTURA_MS);
    }

    function conferir() {
      conferencia = null;
      try {
        var os = lerPendente();
        if (os === null) return; // sem pendência, a conferência acaba aqui
        var pecas = pecasDaBusca();
        var cima = camadaDeCima(ctx);
        // A página ainda montando (sem o campo ou o setBusca) ou ele ainda ocupado: mais 2 s.
        if (!pecas || ocupado(cima)) {
          conferirDepois();
          return;
        }
        esquecerPendente(); // antes da busca: a que lançar não volta a cada 2 s
        abrirAgora(os, pecas, cima);
      } catch (e) {
        esquecerPendente();
        ctx.falhou('abrirOS', e);
      }
    }

    function abrir(os) {
      try {
        if (typeof os !== 'string' || !OS_DO_TOQUE.test(os)) return false;
        var pecas = pecasDaBusca();
        if (!pecas) return false;
        var cima = camadaDeCima(ctx);
        if (ocupado(cima)) {
          guardarPendente(os);
          conferirDepois();
          return 'pendente';
        }
        esquecerPendente(); // a pendente mais velha não vem depois desta
        abrirAgora(os, pecas, cima);
        return 'aberta';
      } catch (e) {
        ctx.falhou('abrirOS', e);
        return false;
      }
    }
    // Não enumerável: o que da página varre a janela não a vê.
    Object.defineProperty(win, '__gcCascaAbrirOS', { value: abrir, enumerable: false, configurable: true, writable: false });

    // A pendência que veio de uma carga anterior desta partida: a conferência retoma (a de outro dia sai aqui).
    if (lerPendente() !== null) conferirDepois();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 10. A chave da equipe (spec 2026-11-08, seções 4.1 e 8)
  // ---------------------------------------------------------------------------------------------------------------

  // A coleta da posição da equipe (Nexus Field 1.2.0) manda os pontos ao Nexus com uma chave do aparelho, que o nativo usa
  // com o app fechado (a página não roda). Quem a pede é a PÁGINA, porque só ela tem o login da Microsoft: o token nunca
  // vai ao nativo, que recebe a chave e o hash da conta. A primeira tentativa sai com a tela do App na frente e 5 s depois
  // do load, pelas peças da seção 8 (a espera da tela do App, o Bearer e o Sair), dentro da qual esta roda:
  //   script -> nativo: {t:'equipePedirAparelho', conta};
  //   nativo -> script: {t:'equipeAparelho', aparelho, versao, temChave}: o id do aparelho, a versão do app e se ele já
  //                     tem a chave DESTA conta;
  //   script -> Nexus:  só com temChave false, POST https://app.gridco.com.br/t/campo/equipe/aparelho, com o Bearer da
  //                     página e {aparelho, app:'NexusField/<versao>'};
  //   script -> nativo: com o 200, {t:'equipeChave', coleta, chave, conta} (com o coleta false, sem a chave).
  //
  // SÓ SEM A CHAVE (o contrato com o chat do Nexus, 08/11/2026): cada pedido gera chave nova e revoga a anterior do par
  // pessoa e aparelho, e pedir a cada carga trocaria a chave a cada abertura do app. A página só pede quando o nativo diz
  // que não tem (temChave false: a instalação nova, a chave que um 401 do envio apagou, a outra conta); sem o campo, ou
  // com outro valor, também não pede.
  //
  // A CONTA (o aparelho dividido): o SHA-256, em hex minúsculo, de "nexus-field-equipe:" + o oid (ou, sem ele, o sub) da
  // parte do meio do próprio token. O nativo guarda a conta com a chave e só diz temChave true com a chave da mesma
  // conta; a de outra conta ele tira antes de responder, como no Sair dela. Caso que criou a regra: na revisão da metade
  // nativa, B que entrava sem o Sair de A ficava com a chave, o aviso aceito e a fila de A, e as posições de B iam ao
  // Nexus em nome de A. O hash não sai do aparelho, e o prefixo o separa de qualquer outro resumo do mesmo oid. O token
  // do pedido ao Nexus é o mesmo de que saiu a conta (não é pedido de novo): a conta que vai com a chave é a do token que
  // o Nexus conferiu.
  //
  // A NOVA TENTATIVA, sem laço e sem nada na tela. Caso que criou a regra: a abertura sem sinal é o comum no campo, e com
  // uma tentativa por carga o aparelho ficava sem chave (e o nativo sem a conta conferida, sem mandar nada) até a carga
  // seguinte, que pode ser no dia seguinte (a volta ao app não recarrega a página). A tentativa TERMINA quando o nativo
  // diz que tem a chave desta conta (temChave true) ou recebe a resposta do Nexus (a chave nova, ou o coleta:false, no
  // equipeChave entregue): o online não pede mais nada nesta carga, porque cada pedido ao Nexus gera chave nova e revoga a
  // anterior, e pedir de novo trocaria a chave à toa. A que não terminou tenta de novo no online e na volta ao app (a
  // página visível), como o registro das notificações da seção 8:
  //   - a que parou antes do nativo (sem login: o Bearer null ou o getTokenMW que lança; o token que não diz de quem é,
  //     sem oid nem sub ou que não é um JWT; a página que não resume a conta) tenta na hora: nada foi pedido a ninguém;
  //   - a que chegou ao nativo (o nativo que não responde, ou responde sem o id do aparelho ou sem o temChave; o 401, o
  //     token vencido; o 404; o 503, a Microsoft fora ou o Nexus sem configuração; outro status; a rede, o CORS ou o tempo
  //     esgotado do fetch; a resposta fora do contrato) tenta no máximo uma vez a cada 10 minutos, contados do pedido ao
  //     nativo (a espera da seção 8, criarEspera): o que chega na espera tenta quando ela acaba;
  //   - com o pedido ao Nexus no ar, nada começa outro: duas respostas trariam duas chaves, e a última a chegar podia ser
  //     a que a outra revogou. Mas nem o token nem o POST esperam para sempre: passados 10 minutos sem resposta, a fase
  //     conta como falha (o POST avisa, motivo 'rede'), e a nova tentativa vale; a resposta atrasada da tentativa velha,
  //     depois de começar a nova, não vale.
  // DEPOIS DE TERMINAR COM A CHAVE, a volta ao app pergunta de novo ao nativo se ela ainda está lá (o pedido do aparelho é
  // local e barato), no máximo uma vez a cada 10 minutos, e o Nexus só é chamado com o temChave false. Caso que criou a
  // regra: o Nexus revoga ou troca as chaves às 9h, o envio do nativo leva o 401, apaga a chave e para, e sem isso a
  // coleta só voltava na próxima carga a frio da página (às vezes no dia seguinte). O coleta:false pergunta de novo só
  // passadas 6 h (PERGUNTAR_SEM_COLETA_MS): sem chave, o nativo diria sempre que não tem, e quem não está na coleta (o
  // supervisor, o administrador) iria ao Nexus a cada volta ao app; sem pergunta nenhuma, o técnico que o Nexus passa a
  // coletar (17/11/2026) esperaria a próxima carga a frio.
  // Avisa ({t:'erro', onde:'equipe', motivo}, com um texto nosso) cada falha do nativo ou do Nexus e, uma vez por carga
  // cada, o token que não diz de quem é e a página que não resume a conta (as falhas que só aparecem no aparelho). O
  // `motivo` é de uma lista fechada (MOTIVOS_DA_EQUIPE, a mesma do Mensageiro.MOTIVOS_DA_PAGINA, que o leva ao log; o
  // texto não vai): é o que separa no logcat do piloto o token sem id (o site), o 401 do Nexus (o público ou o tenant
  // errados) e o CORS (o TypeError do fetch, motivo 'rede'). O Bearer null, não: é o estado comum de quem ainda não
  // entrou, e o aviso a cada abertura seria ruído. Nunca o token, o e-mail, o oid, a conta, o aparelho nem a chave.
  //
  // O SAIR (da seção 8): nada depois dele nesta carga, nem o pedido ao nativo, nem o POST, nem o equipeChave da resposta
  // que chegar depois (a chave seria de quem saiu, e o Sair do nativo já revogou a dele), nem nova tentativa.
  var NEXUS_DA_EQUIPE = 'https://app.gridco.com.br';
  var ROTA_DO_APARELHO = '/t/campo/equipe/aparelho';
  var PREFIXO_DA_CONTA = 'nexus-field-equipe:';
  var CONTA_DA_EQUIPE = /^[0-9a-f]{64}$/;
  // Os motivos dos avisos desta seção: o token sem id e a página que não resume a conta; o nativo que responde sem o id
  // do aparelho; o status do Nexus (401, 404, 5xx, outro); a rede (o CORS e o tempo esgotado também); a resposta fora do
  // contrato; o canal com o nativo que falhou.
  var MOTIVOS_DA_EQUIPE = ['semId', 'semResumo', 'nativo', 'http401', 'http404', 'http5xx', 'httpOutro', 'rede',
    'contrato', 'canal'];

  // O motivo do status que não é o 200 do contrato (a resposta sem status é a fora do contrato).
  function motivoDoStatus(resposta) {
    var status = resposta && typeof resposta.status === 'number' ? resposta.status : null;
    if (status === null) return 'contrato';
    if (status === 401) return 'http401';
    if (status === 404) return 'http404';
    if (status >= 500 && status <= 599) return 'http5xx';
    return 'httpOutro';
  }

  // O id da conta no token da página: o oid ou, sem ele, o sub da parte do meio do JWT (base64url de um JSON), ou null se
  // o token não for um JWT que se leia ou não disser de quem é. O oid é um GUID e o sub um texto ASCII: o texto do atob
  // (um caractere por byte) basta para os dois, e o resto do corpo (um nome com acento) só precisa ser JSON.
  function idDaConta(win, token) {
    var partes = String(token).split('.');
    if (partes.length !== 3 || !partes[1] || typeof win.atob !== 'function') return null;
    var b64 = partes[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    var corpo;
    try {
      corpo = JSON.parse(win.atob(b64));
    } catch (e) {
      return null;
    }
    if (!corpo || typeof corpo !== 'object') return null;
    if (typeof corpo.oid === 'string' && corpo.oid) return corpo.oid;
    if (typeof corpo.sub === 'string' && corpo.sub) return corpo.sub;
    return null;
  }

  // A página tem como resumir a conta? O crypto.subtle só existe em contexto seguro (o App é https), e o TextEncoder em
  // toda WebView que roda este script.
  function podeResumir(win) {
    var subtle = win.crypto && win.crypto.subtle;
    return !!subtle && typeof subtle.digest === 'function' && typeof win.TextEncoder === 'function';
  }

  // A conta: o SHA-256, em hex minúsculo, do prefixo + o id, em UTF-8. Promise do texto (ou de null, se o resumo não
  // tiver o formato); o digest que falha a rejeita.
  function resumoDaConta(win, id) {
    return new Promise(function (ok) {
      ok(win.crypto.subtle.digest('SHA-256', new win.TextEncoder().encode(PREFIXO_DA_CONTA + id)));
    }).then(function (resumo) {
      var bytes = new Uint8Array(resumo);
      var hex = '';
      for (var i = 0; i < bytes.length; i++) hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
      return CONTA_DA_EQUIPE.test(hex) ? hex : null;
    });
  }

  // `pecas` são as da seção 8: quandoLogado(fn) (fn agora, com a tela do App na frente, ou quando ela vier),
  // pedirBearer() (o token da página agora, ou null; nunca lança: a falha sai como Promise rejeitada) e saiu() (o Sair foi
  // tocado nesta carga).
  function instalarEquipe(ctx, pecas) {
    var win = ctx.win;
    var doc = win.document;
    var agendar = win.setTimeout.bind(win);
    var cancelar = win.clearTimeout.bind(win);
    var carregou = false;    // o load desta carga já agendou a primeira tentativa
    // Onde está a tentativa de agora: null (a primeira ainda não começou), 'local' (o token e o resumo da conta), 'nativo'
    // (o pedido do aparelho, à espera do equipeAparelho), 'nexus' (o POST no ar), 'semLogin' (parou antes do nativo),
    // 'falhou' (o nativo ou o Nexus responderam sem terminar, ou não responderam no prazo) ou 'terminou' (o online não
    // pede mais nada nesta carga).
    var fase = null;
    // A tentativa de agora, contada: a resposta atrasada de uma anterior (o token ou o POST que passaram do prazo) não
    // vale depois de a nova começar.
    var tentativa = 0;
    // { bearer, conta }: o pedido ao nativo da tentativa de agora, à espera do equipeAparelho. A tentativa nova o limpa:
    // a resposta atrasada da anterior, que chegasse antes do pedido novo, levaria ao Nexus um segundo pedido.
    var esperando = null;
    var avisados = {};       // os avisos de uma vez por carga: o token sem id e a página que não resume a conta
    // A tentativa terminou com a chave no aparelho (o temChave true, ou a chave nova entregue): a volta ao app pergunta de
    // novo ao nativo se ela ainda está lá (o 401 do envio a apaga). Com o coleta:false, não.
    var comChave = false;
    var reconferir = false;  // a volta ao app pediu essa pergunta, e ela espera a vez (os 10 minutos)
    // Depois do coleta:false, a volta ao app e o online perguntam de novo, mas só passadas 6 h (`semColetaVenceu`). Caso
    // de 17/11/2026: o Nexus passou a coletar de todo técnico com o app, e quem tinha recebido o coleta:false só pedia de
    // novo na próxima carga a frio da página (com o app vivo no fundo, às vezes dias depois). O supervisor e o
    // administrador, que seguem fora da coleta, vão ao Nexus no máximo a cada 6 h.
    var semColetaVenceu = false;
    var timerSemColeta = null;
    // A espera da seção 8 (10 minutos), contada do pedido ao nativo.
    var espera = criarEspera(agendar, cancelar, INTERVALO_PUSH_MS, tentarDeNovo);
    var prazo = null;        // o prazo de 10 minutos da fase 'local' ou 'nexus' de agora

    function avisar(motivo, texto) {
      ctx.falhou('equipe', new Error(texto), MOTIVOS_DA_EQUIPE.indexOf(motivo) >= 0 ? motivo : undefined);
    }

    function avisarUmaVez(motivo, texto) {
      if (avisados[motivo]) return;
      avisados[motivo] = true;
      avisar(motivo, texto);
    }

    // A fase 'local' (o token e o resumo) e a 'nexus' (o POST) não esperam para sempre: o getTokenMW ou o fetch que
    // nunca respondem deixavam a tentativa no ar, e nem o online nem a volta ao app tentavam de novo nesta carga.
    function comecarPrazo(daFase) {
      pararPrazo();
      var minha = tentativa;
      prazo = agendar(function () {
        prazo = null;
        if (minha !== tentativa || fase !== daFase || pecas.saiu()) return;
        if (daFase === 'local') fase = 'semLogin'; // nada foi pedido a ninguém: o próximo online ou volta tenta na hora
        else falhar('rede', 'o registro do aparelho no Nexus não respondeu em 10 minutos');
      }, INTERVALO_PUSH_MS);
    }

    function pararPrazo() {
      if (prazo !== null) { cancelar(prazo); prazo = null; }
    }

    // Com a tela do App na frente (o quandoLogado): o token, a conta e o pedido do aparelho ao nativo. Nada com uma
    // tentativa já no ar ou terminada (o quandoLogado pode rodar isto bem depois do pedido), a não ser a pergunta da volta
    // ao app depois de terminar com a chave.
    function comecar() {
      if (pecas.saiu() || fase === 'local' || fase === 'nexus') return;
      if (fase === 'terminou' && !reconferir) return;
      reconferir = false;
      var minha = ++tentativa;
      fase = 'local';
      esperando = null;
      comecarPrazo('local');
      // A fase de agora ainda é a desta tentativa (o prazo não passou, e outra não começou).
      var vale = function () { return minha === tentativa && fase === 'local' && !pecas.saiu(); };
      // Parou antes do nativo: o prazo da fase sai junto.
      var semLogin = function () { fase = 'semLogin'; pararPrazo(); };
      pecas.pedirBearer().then(function (bearer) {
        if (!vale()) return undefined;
        if (!bearer) { semLogin(); return undefined; }
        var id = idDaConta(win, bearer);
        if (id === null) {
          semLogin();
          avisarUmaVez('semId', 'o token da página não diz de quem é a conta (não é um JWT com o oid ou o sub): a ' +
            'chave da equipe não é pedida');
          return undefined;
        }
        if (!podeResumir(win)) {
          semLogin();
          avisarUmaVez('semResumo', 'a página não tem o crypto.subtle ou o TextEncoder para resumir a conta: a chave ' +
            'da equipe não é pedida');
          return undefined;
        }
        return resumoDaConta(win, id).then(function (conta) {
          if (!vale()) return;
          if (conta === null) {
            semLogin();
            avisarUmaVez('semResumo', 'o resumo da conta saiu fora do formato: a chave da equipe não é pedida');
            return;
          }
          esperando = { bearer: bearer, conta: conta };
          fase = 'nativo';
          pararPrazo();
          espera.recomecar();
          ctx.enviar({ t: 'equipePedirAparelho', conta: conta }, 'equipe', 'canal');
        }, function (e) {
          if (!vale()) return;
          semLogin();
          avisarUmaVez('semResumo', 'o resumo da conta falhou (' + nomeDoErro(e) + '): a chave da equipe não é pedida');
        });
      }).then(null, function () {
        // O getTokenMW que lança: quem avisa o login que falta é a seção 8.
        if (vale()) semLogin();
      });
    }

    // Depois de uma tentativa que não terminou (ou da que terminou com a chave, se a volta ao app pediu): a seguinte, com
    // a tela do App na frente.
    function tentarDeNovo() {
      if (pecas.saiu() || fase === null || fase === 'local' || fase === 'nexus') return;
      if (fase === 'terminou' && !reconferir) return;
      pecas.quandoLogado(comecar);
    }

    // O online e a volta ao app (`volta`).
    function aoPoderTentar(volta) {
      if (pecas.saiu()) return;
      // Parou antes do nativo: nada foi pedido a ninguém, e tenta na hora (como o login que falta na seção 8).
      if (fase === 'semLogin') { tentarDeNovo(); return; }
      // Terminou com a chave: só a volta ao app pergunta de novo ao nativo se ela ainda está lá.
      if (fase === 'terminou' && volta && comChave) reconferir = true;
      // Terminou com o coleta:false: pergunta de novo só passadas as 6 h.
      if (fase === 'terminou' && !comChave && semColetaVenceu) { semColetaVenceu = false; reconferir = true; }
      // O nativo foi chamado (e talvez o Nexus): no máximo uma vez a cada 10 minutos; dentro da espera, quando ela acabar.
      if (fase === 'nativo' || fase === 'falhou' || (fase === 'terminou' && reconferir)) {
        if (espera.ativa()) espera.depois();
        else tentarDeNovo();
      }
      // 'local' e 'nexus': a tentativa de agora está no ar (até o prazo); null: a primeira ainda não começou.
    }

    // A resposta do Nexus foi ao nativo (o enviar devolveu se saiu): entregue, a tentativa terminou (com a chave, se
    // `chave`); o canal que falhou (o enviar já avisou) tenta de novo, porque o nativo não ficou sabendo.
    function entregou(foi, chave) {
      fase = foi ? 'terminou' : 'falhou';
      comChave = foi && chave;
      if (foi && !chave) {
        // O coleta:false: as 6 h recomeçam a cada resposta dele.
        if (timerSemColeta !== null) cancelar(timerSemColeta);
        semColetaVenceu = false;
        timerSemColeta = agendar(function () { timerSemColeta = null; semColetaVenceu = true; }, PERGUNTAR_SEM_COLETA_MS);
      }
    }

    // A falha do nativo ou do Nexus: avisa, e a próxima tentativa sai no online ou na volta ao app.
    function falhar(motivo, texto) {
      fase = 'falhou';
      pararPrazo();
      avisar(motivo, texto + ': tenta de novo no próximo online ou na volta ao app');
    }

    // O registro do aparelho no Nexus, com o token de que saiu a conta. Sem cookie (o Nexus confere só o Bearer) e sem
    // seguir redirecionamento (o Bearer não vai a outro endereço). Nunca lança. A resposta que chega depois de começar
    // outra tentativa (a desta passou do prazo) não vale: a chave dela pode ser a que a nova revoga.
    function registrarNoNexus(este, aparelho, versao) {
      var minha = tentativa;
      // O POST desta tentativa ainda no ar; e a resposta que ainda vale: também a que chegou depois do prazo, enquanto
      // outra tentativa não começou (a chave dela é a última que o Nexus deu). A falha atrasada não avisa de novo.
      var noAr = function () { return minha === tentativa && fase === 'nexus'; };
      var vale = function () { return minha === tentativa && (fase === 'nexus' || fase === 'falhou'); };
      comecarPrazo('nexus');
      new Promise(function (ok) {
        // O gcQuieto é o do próprio campo.html (v284): a barra de carregamento conta só o que o técnico pediu.
        ok(win.fetch(NEXUS_DA_EQUIPE + ROTA_DO_APARELHO, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + este.bearer, 'Content-Type': 'application/json' },
          body: JSON.stringify({ aparelho: aparelho, app: 'NexusField/' + versao }),
          credentials: 'omit',
          redirect: 'error',
          gcQuieto: true,
        }));
      }).then(function (resposta) {
        if (!vale()) return undefined;
        if (!resposta || resposta.status !== 200) {
          if (!noAr()) return undefined;
          falhar(motivoDoStatus(resposta), 'o registro do aparelho no Nexus respondeu ' + situacao(resposta));
          return undefined;
        }
        return new Promise(function (ok) { ok(resposta.json()); }).then(function (dados) {
          // O Sair veio com o pedido no ar: a chave seria de quem saiu.
          if (pecas.saiu() || !vale()) return;
          pararPrazo();
          var objeto = !!dados && typeof dados === 'object';
          if (objeto && dados.coleta === true && typeof dados.chave === 'string' && dados.chave) {
            entregou(ctx.enviar({ t: 'equipeChave', coleta: true, chave: dados.chave, conta: este.conta }, 'equipe',
              'canal'), true);
          } else if (objeto && dados.coleta === false) {
            entregou(ctx.enviar({ t: 'equipeChave', coleta: false, conta: este.conta }, 'equipe', 'canal'), false);
          } else if (noAr()) {
            falhar('contrato', 'o registro do aparelho no Nexus respondeu 200 fora do contrato');
          }
        }, function (e) {
          if (noAr()) falhar('contrato', 'o registro do aparelho no Nexus respondeu 200 que não se lê (' + nomeDoErro(e) + ')');
        });
      }).then(null, function (e) {
        // A rede, o CORS (o TypeError do fetch: hoje o OPTIONS do Nexus responde com o redirecionamento ao login) ou o
        // fetch que lança.
        if (noAr()) falhar('rede', 'o registro do aparelho no Nexus falhou (' + nomeDoErro(e) + ')');
      });
    }

    ctx.ouvirNativo(function (m) {
      if (!m || typeof m !== 'object' || m.t !== 'equipeAparelho') return;
      var este = esperando;
      esperando = null;
      // A resposta sem o pedido da tentativa de agora (repetida, ou atrasada), ou depois do Sair: nada.
      if (este === null || pecas.saiu()) return;
      // Com a chave desta conta, a tentativa terminou: pedir de novo trocaria a chave à toa.
      if (m.temChave === true) { fase = 'terminou'; comChave = true; return; }
      // Sem o campo, ou com outro valor: pedir sem saber trocaria a chave que o aparelho tem; a próxima tentativa
      // pergunta de novo.
      if (m.temChave !== false) { fase = 'falhou'; return; }
      if (typeof m.aparelho !== 'string' || !m.aparelho) {
        falhar('nativo', 'o nativo respondeu sem o id do aparelho');
        return;
      }
      fase = 'nexus';
      registrarNoNexus(este, m.aparelho, typeof m.versao === 'string' ? m.versao : '');
    });

    win.addEventListener('load', function () {
      if (carregou) return;
      carregou = true;
      agendar(function () {
        if (!pecas.saiu()) pecas.quandoLogado(comecar);
      }, ESPERA_PUSH_MS);
    });

    win.addEventListener('online', function () { aoPoderTentar(false); });
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', function () {
        if (doc.visibilityState === 'visible') aoPoderTentar(true);
      });
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Ponto único de entrada
  // ---------------------------------------------------------------------------------------------------------------

  // Liga cada seção e devolve { pronto, descarregar }. `pronto` resolve quando o que precisa terminar antes da
  // página já terminou (as seções acrescentam suas esperas em ctx.prontos). `descarregar()` manda já o que está
  // agrupado, em todas as seções.
  // Sem canal (o nativo não injetou window.gcCasca) não há para quem espelhar: não embrulha nada e não lança.
  function instalar(win, canal, retrato) {
    var vazio = { pronto: Promise.resolve(), descarregar: function () {} };
    if (!win || !canal || typeof canal.postMessage !== 'function') return vazio;

    var ctx = criarContexto(win, canal, retrato || {});
    tentar(ctx, 'espelho-ls', function () {
      var ls = capturarLS(win);
      if (!ls) return;
      ctx.ls = ls;
      // A 4 antes da 3: a sentinela e a restauração gravam pelos originais e decidem se esta carga para; só depois,
      // e só se ela puder espelhar, o espelho liga. Com a marca da perda ainda no localStorage, a carga não espelha,
      // venha a marca de onde vier (a perda que parou, a que a trava não deixou parar, a restauração só da fila): a
      // cópia boa está no nativo. Isso vai em `espelhoDesligado`, que é o que as outras seções conferem. Se a 4 falhar
      // por um erro nosso sem marca, a página abre com o espelho ligado.
      // A exceção é a carga que aplicou o retrato completo da perda: o localStorage dela acabou de voltar do nativo, e o
      // que a página gravar nela vai a ele (se a restauração for interrompida, a próxima a refaz com isso junto).
      tentar(ctx, 'sentinela', function () { conferirSentinelaEFila(ctx, ls); });
      if (temMarcaDePerda(ls) && !ctx.restauracaoDePerda) ctx.espelhoDesligado = true;
      if (!ctx.espelhoDesligado) instalarEspelhoLS(ctx, ls);
    });
    // A 5 depois da 3 e da 4: ela lê o `espelhoDesligado` e o `cargaParada` que a 4 decidiu. A 6 e a 7 não espelham
    // nada e valem em toda carga; a 8 também não espelha, e fica fora só da carga parada (com a 10, que roda dentro dela).
    tentar(ctx, 'idb', function () { instalarIDB(ctx); });
    // Sem a seção 5 nesta carga (a janela sem IndexedDB, ou ele negado), a perda termina só com o localStorage: não há
    // fotos a esperar, e uma marca que nunca saísse deixaria toda carga sem espelho.
    if (ctx.concluirPerda && !ctx.idbCuidaDaPerda) tentar(ctx, 'marca', function () { ctx.concluirPerda(); });
    tentar(ctx, 'janela', function () { instalarJanela(ctx); });
    tentar(ctx, 'voltar', function () { instalarVoltar(ctx); });
    tentar(ctx, 'push', function () { instalarPush(ctx); });
    // A 9 define a função que o nativo chama e, com uma OS pendente desta partida, retoma a conferência; vale em toda carga
    // (a do toque na notificação é uma carga como outra). Ela pergunta à camada de cima da 7, sem depender de a 7 instalar.
    tentar(ctx, 'abrirOS', function () { instalarAbrirOS(ctx); });

    return {
      pronto: Promise.all(ctx.prontos).then(function () { return undefined; }),
      descarregar: function () {
        for (var i = 0; i < ctx.descarregadores.length; i++) {
          try { ctx.descarregadores[i](); } catch (e) { ctx.falhou('descarregar', e); }
        }
      },
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Exportação (Node, nos testes) ou arranque (WebView)
  // ---------------------------------------------------------------------------------------------------------------

  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = {
      instalar: instalar,
      classificar: classificar,
      fnv1a32: fnv1a32,
      CLASSES: CLASSES,
      CHAVE_FILA: CHAVE_FILA,
      SENTINELA_LS: SENTINELA_LS,
      MARCA_PERDA: MARCA_PERDA,
      BANCO_SENTINELA: BANCO_SENTINELA,
      VOLTAR: VOLTAR,
      PUSH: PUSH,
      ABRIR_OS: ABRIR_OS,
      APARELHOS_NO_MAXIMO: APARELHOS_NO_MAXIMO,
    };
  } else if (typeof window !== 'undefined') {
    instalar(window, window.gcCasca, window.__GC_RETRATO__ || {});
  }
})();
