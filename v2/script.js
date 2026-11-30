
  (function () {
    'use strict';

    var VK_LINK = 'https://vk.ru/supsupich';

    // Данные каталога кэшируются в браузере: повторный заход в течение этого времени
    // открывается мгновенно, без обращения к Google. Поставьте 0 — всегда запрашивать заново.
    // v5: в адресах фото появилась версия файла (?v=), старый кэш данных не подходит
    // v6: у товаров появились характеристики отопителей (материал, тип, выходы, мощность,
    //     питание) — данные, сохранённые до обновления, показывали бы карточку без них
    var CACHE_KEY = 'sup-catalog:v6';
    var CACHE_TTL_MS = 3 * 60 * 1000;

    // Сколько картинок запрашивать у сервера за один вызов
    // (должно совпадать с IMAGE_BATCH_LIMIT в Code.gs)
    var IMAGE_BATCH = 6;

    // Сколько вызовов сервера за картинками держать одновременно
    var IMAGE_PARALLEL = 2;

    // Сколько ждать прямую ссылку на фото, прежде чем просить сервер (мс)
    var IMAGE_TIMEOUT_MS = 12000;

    // Сколько раз пробовать добыть одну картинку через сервер
    var IMAGE_MAX_TRIES = 3;

    // Размеры фото. Google отдаёт картинку любого размера из одной и той же ссылки,
    // а «-rj» перекодирует тяжёлый PNG в лёгкий JPEG: было ~2 МБ, стало ~90 КБ.
    // Раньше в плитку подставлялись ссылки по 1,8–2 МБ: браузер захлёбывался,
    // часть фото не грузилась вообще даже через 20 минут.
    var THUMB_SIZE = 'w400-rj';    // плитка каталога (~30–50 КБ)
    var LARGE_SIZE = 'w800-rj';    // карточка товара и просмотр на весь экран (~100–130 КБ)

    // Короткие ключи категорий для ссылок: ?cat=sup, ?cat=kayak, ?cat=acc.
    // Латинские, чтобы ссылка оставалась читаемой — русские буквы превращаются
    // в %D0%A1%D0%B0%D0%BF…, такое и скопировать неудобно.
    var CATEGORY_BY_KEY = {
      sup: 'Сапборды', saps: 'Сапборды', boards: 'Сапборды',
      kata: 'Катамараны', catamaran: 'Катамараны', katamarans: 'Катамараны',
      kayak: 'Каяки', kayaks: 'Каяки',
      acc: 'Аксессуары', accessories: 'Аксессуары',
      // отопители есть на обоих складах, в ссылках нужен свой короткий ключ
      heater: 'Автономные отопители', heaters: 'Автономные отопители',
      sail: 'Паруса', sails: 'Паруса'
    };
    var KEY_BY_CATEGORY = {
      'Сапборды': 'sup', 'Катамараны': 'kata', 'Каяки': 'kayak', 'Аксессуары': 'acc',
      'Автономные отопители': 'heater', 'Паруса': 'sail'
    };

    // Мини-приложение Telegram: по этим двум значениям собирается прямая ссылка
    // вида https://t.me/SupSupich_app/catalog?startapp=vl_9277 — она открывает
    // каталог сразу на нужном складе и товаре, без экрана «Открыть ссылку?».
    var BOT_USERNAME = 'SupSupich_app';
    var MINI_APP_NAME = 'catalog';

    var grid = document.getElementById('grid');
    var stateBox = document.getElementById('state');
    var counter = document.getElementById('counter');
    var searchInput = document.getElementById('search');
    var chips = document.getElementById('chips');
    var warehousesBox = document.getElementById('warehouses');

    // Склад приходит с сервера: он читает параметр ?w= из адреса страницы
    var WAREHOUSE = '<?= warehouse ?>';
    var WAREHOUSE_TITLE = '<?= warehouseTitle ?>';
    // Абсолютный адрес приложения: внутри фрейма Apps Script относительные ссылки не работают
    var BASE_URL = '<?= baseUrl ?>';
    // Адрес, по которому живут данные (?api=…). На Apps Script это тот же адрес,
    // в статической сборке для GitHub — адрес скрипта с данными.
    var API_URL = '<?= apiUrl ?>' || BASE_URL;

    // Страница отдаётся напрямую (ContentService), поэтому google.script.run нет:
    // данные забираем JSONP-запросом к тому же приложению (тег script обходит CORS).
    var apiCounter = 0;
    function apiCall(name, params, onOk, onFail) {
      var callback = '__api' + (++apiCounter);
      var query = ['api=' + encodeURIComponent(name), 'cb=' + callback];
      var source = params || {};
      Object.keys(source).forEach(function (key) {
        var value = source[key];
        if (value === undefined || value === null) return;
        query.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
      });

      var script = document.createElement('script');
      var finished = false;

      function cleanup() {
        if (script.parentNode) script.parentNode.removeChild(script);
        try { delete window[callback]; } catch (e) { window[callback] = undefined; }
      }

      window[callback] = function (data) {
        finished = true;
        cleanup();
        if (onOk) onOk(data);
      };

      script.onerror = function () {
        if (finished) return;
        finished = true;
        cleanup();
        if (onFail) onFail(new Error('не удалось связаться с сервером'));
      };

      var separator = API_URL.indexOf('?') === -1 ? '?' : '&';
      script.src = API_URL + separator + query.join('&');
      document.head.appendChild(script);

      window.setTimeout(function () {
        if (finished) return;
        finished = true;
        cleanup();
        if (onFail) onFail(new Error('сервер не ответил вовремя'));
      }, 30000);
    }

    // Переключение склада без перезагрузки страницы: данные запрашиваются заново,
    // поэтому переход не зависит от особенностей фрейма Apps Script.
    function switchWarehouse(key) {
      if (!key || key === WAREHOUSE) return;

      WAREHOUSE = key;
      var titles = { bl: 'Балашиха', vl: 'Владивосток' };
      WAREHOUSE_TITLE = titles[key] || key;

      // Сбрасываем состояние каталога и кэш картинок прошлого склада
      ALL = [];
      category = 'all';
      currentProduct = null;
      imageCache = {};
      requestedKeys = {};
      pendingKeys = [];
      retryKeys = [];
      batchRunning = 0;
      if (retryTimer) { window.clearTimeout(retryTimer); retryTimer = 0; }
      try { closeModal(true); } catch (e) { /* карточка не открыта */ }

      syncWarehouses();
      refreshProducts(false);
      updateUrlState();
    }

    // Клик по вкладке склада: переключаем на месте, без перехода по ссылке
    if (warehousesBox) {
      warehousesBox.addEventListener('click', function (event) {
        var link = event.target && event.target.closest ? event.target.closest('.wh') : null;
        if (!link) return;
        var key = link.getAttribute('data-wh');
        if (!key) return;
        event.preventDefault();          // не уходим по href — остаёмся на странице
        switchWarehouse(key);
      });
    }

    // Подсвечивает активный склад и пишет его в подзаголовок.
    // Адреса ссылок уже пришли с сервера готовыми — здесь их не пересобираем.
    function syncWarehouses() {
      if (warehousesBox) {
        var links = warehousesBox.querySelectorAll('.wh');
        for (var i = 0; i < links.length; i++) {
          var isActive = links[i].getAttribute('data-wh') === WAREHOUSE;
          if (isActive) links[i].classList.add('is-active');
          else links[i].classList.remove('is-active');
        }
      }
      var subtitle = document.querySelector('.brand__subtitle');
      if (subtitle && WAREHOUSE_TITLE) {
        subtitle.textContent = WAREHOUSE_TITLE + ' · наличие и цены';
      }
    }

    // Кнопки категорий собираются по фактическим категориям этого склада
    function buildChips() {
      if (!chips) return;
      var order = ['Сапборды', 'Катамараны', 'Каяки', 'Аксессуары'];
      var seen = {};
      ALL.forEach(function (item) {
        var name = String(item.category || '').trim();
        if (!name) return;
        seen[name] = true;
        if (order.indexOf(name) === -1) order.push(name);
      });

      // Если выбранной категории в этом складе нет — возвращаемся ко всем товарам
      if (category !== 'all' && !seen[category]) category = 'all';

      var html = '<button class="chip' + (category === 'all' ? ' is-active' : '') +
        '" type="button" data-cat="all">Все</button>';
      for (var i = 0; i < order.length; i++) {
        var name = order[i];
        if (!seen[name]) continue;   // категории, которой на этом складе нет, не показываем
        html += '<button class="chip' + (category === name ? ' is-active' : '') +
          '" type="button" data-cat="' + esc(name) + '">' + esc(name) + '</button>';
      }
      chips.innerHTML = html;
      updateChipsHint();   // список мог стать шире экрана — включаем подсказку прокрутки
    }
    var loader = document.getElementById('loader');
    var loaderFill = document.getElementById('loaderFill');
    var loaderPercent = document.getElementById('loaderPercent');

    var modal = document.getElementById('modal');
    var modalMedia = document.getElementById('modalMedia');
    var modalImage = document.getElementById('modalImage');
    var modalPh = document.getElementById('modalPh');
    var modalTag = document.getElementById('modalTag');
    var modalTitle = document.getElementById('modalTitle');
    var modalCode = document.getElementById('modalCode');
    var modalBadge = document.getElementById('modalBadge');
    var modalPrice = document.getElementById('modalPrice');
    var modalStock = document.getElementById('modalStock');
    var modalPriceOpt = document.getElementById('modalPriceOpt');
    var modalPriceOptCaption = document.getElementById('modalPriceOptCaption');
    var modalPrice5 = document.getElementById('modalPrice5');
    var modalSpecs = document.getElementById('modalSpecs');
    var modalProse = document.getElementById('modalProse');

    // «Поделиться» и всплывающее сообщение
    var shareVk = document.getElementById('shareVk');
    var shareTg = document.getElementById('shareTg');
    var shareWa = document.getElementById('shareWa');
    var shareMax = document.getElementById('shareMax');
    var shareCopy = document.getElementById('shareCopy');
    var toast = document.getElementById('toast');
    var toastTimer = 0;
    var modalZoom = document.getElementById('modalZoom');
    var modalClose = modal.querySelector('.modal__close');
    var modalPanel = modal.querySelector('.modal__panel');

    // Галерея: одна сцена и лента миниатюр, если фото больше одного
    var galleryThumbs = document.getElementById('galleryThumbs');
    var galleryPrev = document.getElementById('galleryPrev');
    var galleryNext = document.getElementById('galleryNext');
    var galleryCounter = document.getElementById('galleryCounter');
    var galleryImages = [];   // ссылки на фото текущего товара
    var galleryIndex = 0;

    var viewer = document.getElementById('viewer');
    var viewerImage = document.getElementById('viewerImage');
    var viewerClose = document.getElementById('viewerClose');
    var viewerPrev = document.getElementById('viewerPrev');
    var viewerNext = document.getElementById('viewerNext');
    var viewerCounter = document.getElementById('viewerCounter');
    var lastFocused = null;   // куда вернуть фокус после закрытия карточки товара

    /* ------------------- Telegram Mini App ------------------- */

    // Внутри Telegram подключаемся к SDK: тёмная тема по настройкам клиента,
    // системная кнопка «Назад» вместо закрытия приложения, стабильная высота
    // вьюпорта и запрет свайпа вниз (иначе скролл карточки закрывает витрину).
    // В обычном браузере tgApp остаётся null и ни один вызов не выполняется.
    //
    // Сам скрипт SDK подключён с async: telegram.org в России бывает недоступен,
    // и блокирующий тег держал страницу белой, пока запрос не отвалится. Поэтому
    // присоединяемся не «на старте», а как только SDK появился (проверяем сразу,
    // затем коротко опрашиваем и слушаем load).
    var tgApp = null;
    var tgBound = false;

    function tgIsDark() {
      if (!tgApp) return false;
      var scheme = tgApp.colorScheme || (tgApp.themeParams && tgApp.themeParams.color_scheme);
      return scheme === 'dark';
    }

    // Перекрашиваем витрину под тему клиента и сообщаем Telegram цвет шапки
    function tgTheme() {
      if (!tgApp) return;
      var dark = tgIsDark();
      document.body.classList.toggle('tg-dark', dark);
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', dark ? '#0e1b1f' : '#0a3f4a');
      try {
        if (tgApp.setHeaderColor) tgApp.setHeaderColor(dark ? '#0e1b1f' : '#0a3f4a');
        if (tgApp.setBackgroundColor) tgApp.setBackgroundColor(dark ? '#0e1b1f' : '#f6f1e8');
      } catch (e) { /* старые версии клиента не знают этих методов */ }
    }

    // Высоту вьюпорта Telegram отдаёт в пикселях: без неё страница прыгает
    function tgHeight() {
      if (!tgApp) return;
      var h = tgApp.viewportStableHeight || tgApp.viewportHeight;
      if (h) document.documentElement.style.setProperty('--tg-vh', h + 'px');
    }

    // Системная «Назад» нужна, только когда открыта карточка или просмотр фото
    function tgBack() {
      if (!tgApp || !tgApp.BackButton) return;
      var open = !modal.classList.contains('is-hidden') || !viewer.classList.contains('is-hidden');
      try {
        if (open) tgApp.BackButton.show();
        else tgApp.BackButton.hide();
      } catch (e) { /* метод есть не во всех версиях */ }
    }

    // Параметр ссылки, с которой открыли мини-приложение (t.me/…?startapp=vl_9277).
    // Берём из SDK, а если SDK не загрузился (telegram.org в РФ часто недоступен) —
    // вычитываем прямо из адреса: Telegram кладёт данные в #tgWebAppData=…
    function tgStartParamFromUrl() {
      var address = String(window.location.href || '');

      // 1) Данные мини-приложения: Telegram кладёт их в #tgWebAppData=…
      if (address.indexOf('tgWebAppData') >= 0) {
        var match = address.match(/[#&?]tgWebAppData=([^&]*)/);
        if (match) {
          var data;
          try { data = decodeURIComponent(match[1]); } catch (e) { data = match[1]; }
          var found = data.match(/(?:^|&)start_param=([^&]*)/);
          if (found) {
            var value = found[1];
            try { value = decodeURIComponent(value); } catch (e) { /* как есть */ }
            return value;
          }
        }
      }

      // 2) Отдельным параметром в hash: #…&tgWebAppStartParam=vl&tgWebAppVersion=…
      var startParamHash = address.match(/[#&]tgWebAppStartParam=([^&]*)/);
      if (startParamHash) {
        var fromHash = startParamHash[1];
        try { fromHash = decodeURIComponent(fromHash); } catch (e) { /* как есть */ }
        if (fromHash) return fromHash;
      }

      // 3) Параметр могли дописать прямо в адрес: ?startapp=vl или #startapp=vl
      var direct = address.match(/[?&#]startapp=([^&]*)/);
      if (direct) {
        var raw = direct[1];
        try { raw = decodeURIComponent(raw); } catch (e) { /* как есть */ }
        return raw;
      }

      return '';
    }

    function tgStartParam() {
      if (tgApp) {
        try {
          var fromSdk = (tgApp.initDataUnsafe && tgApp.initDataUnsafe.start_param) || '';
          if (fromSdk) return String(fromSdk);
        } catch (e) { /* SDK без initData — пойдём через адрес */ }
      }
      return tgStartParamFromUrl();
    }

    // Одна попытка подключиться к SDK. true — уже подключены (или только что).
    function tgAttach() {      if (tgBound) return true;
      tgApp = (window.Telegram && window.Telegram.WebApp) || null;
      if (!tgApp) return false;
      tgBound = true;

      try {
        tgApp.ready();
        tgApp.expand();
        if (tgApp.disableVerticalSwipes) tgApp.disableVerticalSwipes();
      } catch (e) { /* SDK не инициализировался — работаем как обычный сайт */ }

      tgTheme();
      tgHeight();

      if (tgApp.onEvent) {
        tgApp.onEvent('themeChanged', tgTheme);
        tgApp.onEvent('viewportChanged', tgHeight);
      }

      if (tgApp.BackButton && tgApp.BackButton.onClick) {
        tgApp.BackButton.onClick(function () {
          if (!viewer.classList.contains('is-hidden')) closeViewer();
          else if (!modal.classList.contains('is-hidden')) closeModal(false);
          tgBack();
        });
      }

      tgBack();
      applyStartParam();   // ссылка вида t.me/…/catalog?startapp=vl_9277
      return true;
    }

    if (!tgAttach()) {
      // SDK грузится в фоне: пробуем сразу, затем 20 раз по 250 мс и на событие load
      var tgTries = 0;
      var tgTimer = window.setInterval(function () {
        if (tgAttach() || ++tgTries > 20) window.clearInterval(tgTimer);
      }, 250);
      window.addEventListener('load', tgAttach);
    }

    // Ждёт появления SDK не дольше timeoutMs и только потом вызывает callback.
    // Нужно на старте: без SDK неизвестен start_param, и первый запрос данных ушёл бы
    // за складом по умолчанию, а человек увидел бы не тот склад.
    function tgWaitForSdk(callback, timeoutMs) {
      if (tgAttach()) { callback(); return; }

      var waited = 0;
      var step = 100;
      var limit = timeoutMs || 1200;
      var timer = window.setInterval(function () {
        waited += step;
        if (tgAttach() || waited >= limit) {
          window.clearInterval(timer);
          callback();
        }
      }, step);
    }

    // Открыты ли мы внутри Telegram. Клиент добавляет в адрес параметры tgWebAppData,
    // поэтому ожидание SDK включаем только там — в обычном браузере оно не нужно
    // и лишь оттягивало бы загрузку данных.
    function tgLooksLikeTelegram() {
      if (tgApp || (window.Telegram && window.Telegram.WebApp)) return true;
      var address = String(window.location.href || '');
      return address.indexOf('tgWebAppData') >= 0 || address.indexOf('tgWebAppStartParam') >= 0;
    }

    var ALL = [];             // товары из таблицы
    var category = 'all';     // выбранная категория
    var query = '';           // строка поиска
    var currentProduct = null;
    var pendingProductId = '';  // товар из ссылки, ждём загрузки данных
    var booted = false;         // первая отрисовка состоялась

    var imageCache = {};      // ключ картинки -> data:image/...;base64 (на время сессии)
    var pendingKeys = [];     // ключи, которым нужен добор через сервер
    var retryKeys = [];       // ключи, которые не отдались: попробуем ещё раз после паузы
    var requestedKeys = {};   // ключ -> сколько раз уже просили сервер
    var batchRunning = 0;     // сколько вызовов getImages сейчас в работе
    var retryTimer = 0;       // таймер повторной попытки
    var loaderTimer = null;      // отложенный рост шкалы до 62%
    var loaderHideTimer = null;  // отложенное скрытие шкалы после 100%

    /* ------------------------- шкала загрузки ------------------------- */

    function setProgress(percent) {
      var value = Math.max(0, Math.min(100, percent));
      loaderFill.style.width = value + '%';
      loaderPercent.textContent = Math.round(value) + '%';
    }

    function startLoader() {
      // Новая загрузка отменяет отложенное скрытие шкалы от прошлой:
      // иначе предыдущий «финиш» гасит шкалу, которую только что показали
      if (loaderHideTimer) { window.clearTimeout(loaderHideTimer); loaderHideTimer = null; }
      if (loaderTimer) { window.clearTimeout(loaderTimer); loaderTimer = null; }
      loader.classList.remove('is-hidden');
      stateBox.className = 'state is-hidden';
      setProgress(12);
      // Пока идёт запрос, плавно доводим шкалу до 62% — чтобы было видно движение
      loaderTimer = window.setTimeout(function () { setProgress(62); }, 300);
    }

    function finishLoader() {
      if (loaderTimer) { window.clearTimeout(loaderTimer); loaderTimer = null; }
      setProgress(100);
      if (loaderHideTimer) window.clearTimeout(loaderHideTimer);
      loaderHideTimer = window.setTimeout(function () {
        loader.classList.add('is-hidden');
        loaderHideTimer = null;
      }, 260);
    }

    /* --------------------------- утилиты --------------------------- */

    // Экранирование данных из таблицы, чтобы они не сломали разметку
    function esc(value) {
      return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    // Числа из таблицы: целые — без копеек, дробные — с запятой (например, остаток 9,99)
    function formatNumber(value) {
      return (Number(value) || 0).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
    }

    function money(value) {
      var number = Number(value) || 0;
      if (number <= 0) return 'Цена по запросу';
      return formatNumber(number) + ' \u20BD';
    }

    // Оптовая цена из столбца «Цена от 20 шт.» (или «от 5 шт.» — название берём из таблицы).
    // Пусто, если столбца нет или цена не заполнена.
    function price5Text(product) {
      var value = Number(product.price5) || 0;
      if (value <= 0) return '';
      var label = String(product.price5Title || '').replace(/\s+/g, ' ').trim();
      if (!label) label = 'Оптовая цена';
      return label + ': ' + money(value);
    }

    // Подпись под оптовой ценой: из «Цена от 20 шт.» получается «от 20 шт.»
    function wholesaleCaption(title) {
      var text = String(title || '').replace(/\s+/g, ' ').trim();
      var match = text.match(/от\s*(\d+)/i);
      if (match) return 'от ' + match[1] + ' шт.';
      return 'оптом';
    }

    // Габариты из столбцов G/H/I — показываем только заполненные части
    function sizeText(product) {
      var parts = [product.length, product.width, product.thickness].filter(function (value) {
        return Number(value) > 0;
      });
      if (!parts.length) return '';
      return parts.map(formatNumber).join(' \u00D7 ') + ' см';
    }

    // Иконки характеристик: контур 24×24, цвет наследуется от текста
    var SPEC_ICONS = {
      size: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16"/><path d="M7 8v8M17 8v8"/><path d="M4 12l2.6-2.4M4 12l2.6 2.4M20 12l-2.6-2.4M20 12l-2.6 2.4"/></svg>',
      pressure: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4.2-4.2"/><circle cx="12" cy="17" r="1.3" fill="currentColor" stroke="none"/></svg>',
      weight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 20 8v8.5L12 21l-8-4.5V8l8-4.5Z"/><path d="M4 8l8 4.5 8-4.5"/><path d="M12 12.5V21"/></svg>',
      load: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5v9"/><path d="M8.4 9l3.6 3.6L15.6 9"/><path d="M4 16.5h16"/><path d="M7 20.5h10"/></svg>',
      quality: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z"/><path d="m3 12.5 9 4.5 9-4.5"/><path d="m3 17.5 9 4.5 9-4.5"/></svg>',
      brand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5 8.5 3H21v12.5L15.5 21H3V8.5Z"/><circle cx="8" cy="8" r="1.3"/></svg>',

      // Отопители: свои иконки — пластина, кожух с ручкой, решётка, пламя, вилка
      material: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="7" width="16" height="10" rx="2.2"/><path d="M4 12h16"/></svg>',
      heater: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="8.5" width="15" height="11" rx="2.5"/><path d="M9.5 8.5V6.5A1.5 1.5 0 0 1 11 5h2a1.5 1.5 0 0 1 1.5 1.5v2"/></svg>',
      outlets: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="7" width="17" height="10" rx="2.5"/><path d="M8.2 7v10M12 7v10M15.8 7v10"/></svg>',
      power: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21a5.5 5.5 0 0 0 5.5-5.5c0-3.2-2-6.4-5.5-9.5-3.5 3.1-5.5 6.3-5.5 9.5A5.5 5.5 0 0 0 12 21Z"/><path d="M12 21a2.4 2.4 0 0 0 2.4-2.4c0-1.4-.9-2.8-2.4-4.2-1.5 1.4-2.4 2.8-2.4 4.2A2.4 2.4 0 0 0 12 21Z"/></svg>',
      supply: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3.5V7M15 3.5V7"/><path d="M6.5 7h11v3.2a5.5 5.5 0 0 1-11 0V7Z"/><path d="M12 15.7v4.8"/></svg>'
    };

    // Числовые характеристики карточки товара: только заполненные поля.
    // «Качество» показываем только у двухслойных — у однослойных это не характеристика выбора.
    function specRows(product) {
      var list = [];
      var size = sizeText(product);
      if (size) list.push({ icon: 'size', label: 'Размер', value: size });
      if (Number(product.pressure) > 0) list.push({ icon: 'pressure', label: 'Давление', value: formatNumber(product.pressure) + ' PSI' });
      if (Number(product.weight) > 0) list.push({ icon: 'weight', label: 'Вес упаковки', value: formatNumber(product.weight) + ' кг' });
      if (Number(product.load) > 0) list.push({ icon: 'load', label: 'Максимальная нагрузка', value: formatNumber(product.load) + ' кг' });
      var quality = String(product.quality || product.layers || '').trim();
      if (/двухслой/i.test(quality)) list.push({ icon: 'quality', label: 'Качество', value: quality });

      // Характеристики автономных отопителей — подписи как в шапке таблицы.
      // У сапбордов этих столбцов нет, поэтому плитки не появляются.
      if (product.material) list.push({ icon: 'material', label: 'Материал выхода', value: product.material });
      if (product.heaterType) list.push({ icon: 'heater', label: 'Тип', value: product.heaterType });
      if (Number(product.outlets) > 0) list.push({ icon: 'outlets', label: 'Количество выходов', value: formatNumber(product.outlets) });
      if (Number(product.power) > 0) list.push({ icon: 'power', label: 'Мощность, кВт', value: formatNumber(product.power) });
      if (product.supply) list.push({ icon: 'supply', label: 'Питание', value: product.supply });

      if (product.brand) list.push({ icon: 'brand', label: 'Бренд', value: product.brand });
      return list;
    }

    // Текстовые блоки под характеристиками: описание и комплектация
    function proseRows(product) {
      var list = [];
      if (product.description) list.push({ label: 'Описание', value: product.description });
      if (product.equipment) list.push({ label: 'Комплектация', value: product.equipment });
      return list;
    }

    // Строки под названием в витрине: габариты и максимальная нагрузка
    function cardSizeText(product) {
      var size = sizeText(product);
      return size ? 'Габариты: ' + size : '';
    }

    function cardLoadText(product) {
      return Number(product.load) > 0 ? 'Максимальная нагрузка: ' + formatNumber(product.load) + ' кг' : '';
    }

    // Устойчивый цвет заглушки — свой для каждого товара
    function hue(text) {
      var h = 0;
      for (var i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 360;
      return h;
    }

    function placeholderStyle(seed) {
      var h = hue(seed || '?');
      return '--c1:hsl(' + h + ',62%,52%);--c2:hsl(' + ((h + 32) % 360) + ',72%,38%)';
    }

    function showState(html) {
      grid.innerHTML = '';
      counter.textContent = '';
      stateBox.className = 'state';
      stateBox.innerHTML = html;
    }

    function findProduct(id) {
      if (!id) return null;
      for (var i = 0; i < ALL.length; i++) {
        if (ALL[i].code === id || ALL[i].imageKey === id) return ALL[i];
      }
      return null;
    }

    /* ------------------------- кэш браузера ------------------------- */

    // Кэш браузера свой для каждого склада — иначе при переключении мелькал бы чужой каталог
    function cacheKey() {
      return CACHE_KEY + ':' + WAREHOUSE;
    }

    function readCache() {
      try {
        var raw = window.localStorage.getItem(cacheKey());
        if (!raw) return null;
        var parsed = JSON.parse(raw);
        if (!parsed || !parsed.products || !parsed.products.length) return null;
        return parsed;
      } catch (e) {
        return null;   // режим инкогнито или кэш запрещён — просто грузим с сервера
      }
    }

    function writeCache(products) {
      try {
        window.localStorage.setItem(cacheKey(), JSON.stringify({ time: Date.now(), products: products }));
      } catch (e) {
        /* кэш переполнен или запрещён — не страшно */
      }
    }

    /* ---------------- Кнопка «Связаться» с выбором мессенджера ---------------- */

    // Стартовое сообщение — подставляется в Telegram и WhatsApp при переходе по ссылке
    var GREETING = 'Здравствуйте, я хочу приобрести сапборд.';
    var GREETING_PARAM = encodeURIComponent(GREETING);

    // Ссылки для связи. Замените на свои.
    // Telegram — личная ссылка-приглашение в диалог (её выдаёт само приложение).
    // WhatsApp открывает диалог сразу с подставленным текстом.
    // MAX: публичных ников для личных профилей нет — ссылка на чат это персональный
    // токен, его выдаёт приложение: Настройки → «Пригласить друзей» → «Скопировать ссылку».
    var CONTACTS = [
      { id: 'telegram', title: 'Telegram', href: 'https://t.me/supsupich' },
      { id: 'whatsapp', title: 'WhatsApp', href: 'https://wa.me/79516943795?text=' + GREETING_PARAM },
      { id: 'max', title: 'Max', href: 'https://max.ru/u/f9LHodD0cOLhOawL6RIkpCW9eVyBQt8w04eDPsidLIRtWCBmE_RR4rXFov8' },
      { id: 'vk', title: 'VK', href: 'https://vk.ru/supsupich' }
    ];

    // Telegram, WhatsApp и VK — официальные логотипы (набор simple-icons).
    // Для MAX официального SVG в открытом доступе нет, поэтому буква M
    // на фирменном градиенте мессенджера.
    var CONTACT_ICONS = {
      phone: '<svg viewBox="0 0 24 24" fill="#0f766e" aria-hidden="true"><path d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.4 0 .8-.2 1l-2.3 2.2z"/></svg>',
      telegram: '<svg viewBox="0 0 24 24" fill="#26A5E4" aria-hidden="true"><path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>',
      whatsapp: '<svg viewBox="0 0 24 24" fill="#25D366" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>',
      vk: '<svg viewBox="0 0 24 24" fill="#0077FF" aria-hidden="true"><path d="m9.489.004.729-.003h3.564l.73.003.914.01.433.007.418.011.403.014.388.016.374.021.36.025.345.03.333.033c1.74.196 2.933.616 3.833 1.516.9.9 1.32 2.092 1.516 3.833l.034.333.029.346.025.36.02.373.025.588.012.41.013.644.009.915.004.98-.001 3.313-.003.73-.01.914-.007.433-.011.418-.014.403-.016.388-.021.374-.025.36-.03.345-.033.333c-.196 1.74-.616 2.933-1.516 3.833-.9.9-2.092 1.32-3.833 1.516l-.333.034-.346.029-.36.025-.373.02-.588.025-.41.012-.644.013-.915.009-.98.004-3.313-.001-.73-.003-.914-.01-.433-.007-.418-.011-.403-.014-.388-.016-.374-.021-.36-.025-.345-.03-.333-.033c-1.74-.196-2.933-.616-3.833-1.516-.9-.9-1.32-2.092-1.516-3.833l-.034-.333-.029-.346-.025-.36-.02-.373-.025-.588-.012-.41-.013-.644-.009-.915-.004-.98.001-3.313.003-.73.01-.914.007-.433.011-.418.014-.403.016-.388.021-.374.025-.36.03-.345.033-.333c.196-1.74.616-2.933 1.516-3.833.9-.9 2.092-1.32 3.833-1.516l.333-.034.346-.029.36-.025.373-.02.588-.025.41-.012.644-.013.915-.009ZM6.79 7.3H4.05c.13 6.24 3.25 9.99 8.72 9.99h.31v-3.57c2.01.2 3.53 1.67 4.14 3.57h2.84c-.78-2.84-2.83-4.41-4.11-5.01 1.28-.74 3.08-2.54 3.51-4.98h-2.58c-.56 1.98-2.22 3.78-3.8 3.95V7.3H10.5v6.92c-1.6-.4-3.62-2.34-3.71-6.92Z"/></svg>',
      max: '<svg viewBox="0 0 24 24" aria-hidden="true">' +
           '<defs><linearGradient id="maxBrand" x1="0" y1="0" x2="1" y2="1">' +
           '<stop offset="0" stop-color="#00D4FF"/><stop offset=".5" stop-color="#7B68EE"/>' +
           '<stop offset="1" stop-color="#8B00FF"/></linearGradient></defs>' +
           '<rect width="24" height="24" rx="7" fill="url(#maxBrand)"/>' +
           '<text x="12" y="16.6" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" ' +
           'font-size="13" font-weight="700" fill="#ffffff">M</text></svg>'
    };

    // Иконки соцсетей в блоке «Поделиться» — те же, что в кнопке «Связаться».
    // У MAX градиент залит по id, поэтому для второй копии иконки id свой.
    (function fillShareIcons() {
      var icons = {
        shareVk: CONTACT_ICONS.vk,
        shareTg: CONTACT_ICONS.telegram,
        shareWa: CONTACT_ICONS.whatsapp,
        shareMax: String(CONTACT_ICONS.max || '').replace(/maxBrand/g, 'maxBrandShare')
      };

      Object.keys(icons).forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.innerHTML = icons[id] || '';
      });
    })();

    // Разметка кнопки «Связаться» вместе с раскрывающимся списком
    function contactHTML(extraClass) {
      var items = CONTACTS.map(function (contact) {
        return '<a class="contact-menu__item" href="' + esc(contact.href) + '" target="_blank" rel="noopener">' +
                 '<span class="contact-menu__icon">' + (CONTACT_ICONS[contact.id] || '') + '</span>' +
                 '<span>' + esc(contact.title) + '</span>' +
               '</a>';
      }).join('');

      return '<div class="contact' + (extraClass ? ' ' + extraClass : '') + '">' +
               '<button class="btn btn--vk contact__toggle" type="button" aria-haspopup="true" aria-expanded="false">' +
                 'Связаться<span class="contact__caret"></span>' +
               '</button>' +
               '<div class="contact-menu" role="menu">' + items + '</div>' +
             '</div>';
    }

    function closeContactMenus() {
      Array.prototype.forEach.call(document.querySelectorAll('.contact.is-open'), function (wrap) {
        wrap.classList.remove('is-open');
        var card = wrap.closest('.card');
        if (card) card.classList.remove('is-menu-open');   // вернуть карточку на обычный слой
        var button = wrap.querySelector('.contact__toggle');
        if (button) button.setAttribute('aria-expanded', 'false');
      });
    }

    function toggleContactMenu(button) {
      var wrap = button.closest('.contact');
      if (!wrap) return;

      var willOpen = !wrap.classList.contains('is-open');
      closeContactMenus();   // открытым может быть только один список

      wrap.classList.toggle('is-open', willOpen);
      var card = wrap.closest('.card');
      if (card) card.classList.toggle('is-menu-open', willOpen);   // поднять карточку над соседними
      button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    }

    /* ---------------------- отрисовка карточек ---------------------- */

    // Ссылка на фото нужного размера. Одна и та же ссылка Google отдаёт картинку
    // в любом масштабе, поэтому «=s2048» в конце заменяем на нужный размер.
    // У ссылок с Диска параметра размера нет — просто дописываем его.
    function imageVariant(url, size) {
      if (!url) return '';
      var text = String(url);
      if (/=[swh]\d+/.test(text)) return text.replace(/=[swh]\d+/, '=' + size);
      if (text.indexOf('googleusercontent.com/d/') !== -1) return text + '=' + size;
      return text;
    }

    // Что подставить в src плитки: уже добытая картинка, затем base64 из списка,
    // затем лёгкая ссылка Google
    function imageSrc(product) {
      return imageCache[product.imageKey] || product.image || imageVariant(product.imageUrl, THUMB_SIZE);
    }

    // Крупный вариант для карточки товара — если фото уже добыли, берём его
    function imageSrcLarge(product) {
      return imageCache[product.imageKey] || product.image || imageVariant(product.imageUrl, LARGE_SIZE);
    }

    function cardHTML(product) {
      var src = imageSrc(product);
      var key = esc(product.imageKey);
      // Фото грузим не сразу, а когда карточка появляется на экране (data-src).
      // Так браузер не запрашивает сто картинок разом и не упирается в лимиты Google.
      var img = src
        ? '<img data-src="' + esc(src) + '" alt="' + esc(product.name) + '" decoding="async" data-key="' + key + '">'
        : '';
      var code = product.code ? '<span class="card__code">Артикул: ' + esc(product.code) + '</span>' : '';
      // Наличие стоит сразу под артикулом — это первое, что смотрят после названия
      var stockText = product.stock
        ? 'В наличии · ' + esc(formatNumber(product.stock)) + ' шт.'
        : 'Нет в наличии';
      var stock = '<div class="stock' + (product.stock ? '' : ' is-out') + '">' + stockText + '</div>';
      var specsText = cardSizeText(product);
      var specs = '<div class="card__specs' + (specsText ? '' : ' is-hidden') + '">' + esc(specsText) + '</div>';
      var loadText = cardLoadText(product);
      var load = '<div class="card__load' + (loadText ? '' : ' is-hidden') + '">' + esc(loadText) + '</div>';
      // Значок качества: только для двухслойных, ставим напротив артикула
      var twoLayer = /двухслой/i.test(product.quality || '');
      var badge = '<span class="card__badge' + (twoLayer ? '' : ' is-hidden') + '">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z"/><path d="m3 12.5 9 4.5 9-4.5"/></svg>' +
        'Двухслойный</span>';
      var meta = '<div class="card__meta">' + code + badge + '</div>';

      // Цены как в карточке товара: за 1 штуку слева, опт справа, подписи под числами.
      // Наличие — под ценами, за разделительной линией
      var optPrice = Number(product.price5) || 0;
      // В плитке цена не переносится, поэтому «Цена по запросу» сокращаем
      var retailText = (Number(product.price) || 0) > 0 ? money(product.price) : 'По запросу';
      var prices = '<div class="card__prices">' +
        '<div class="card__prices-row">' +
          '<div class="price-item">' +
            '<span class="price">' + retailText + '</span>' +
            '<span class="price-item__caption">за 1 шт.</span>' +
          '</div>' +
          (optPrice > 0
            ? '<div class="price-item price-item--opt">' +
                '<span class="price-item__value">' + money(optPrice) + '</span>' +
                '<span class="price-item__caption">' + esc(wholesaleCaption(product.price5Title)) + '</span>' +
              '</div>'
            : '') +
        '</div>' +
        '<div class="card__prices-stock">' + stock + '</div>' +
      '</div>';

      return '' +
        '<article class="card">' +
          '<div class="card__media" data-open="' + key + '">' +
            '<div class="ph" style="' + placeholderStyle(product.imageKey) + '">' +
              esc((product.name || '?').trim().charAt(0).toUpperCase()) +
            '</div>' +
            img +
            '<span class="tag">' + esc(product.category) + '</span>' +
          '</div>' +
          '<div class="card__body">' +
            '<h2 class="card__title" data-open="' + key + '" title="' + esc(product.name) + '">' + esc(product.name) + '</h2>' +
            meta +
            specs +
            load +
            prices +
            '<div class="card__actions">' +
              '<button class="btn btn--ghost" type="button" data-open="' + key + '">Подробнее</button>' +
              contactHTML('') +
            '</div>' +
          '</div>' +
        '</article>';
    }

    // Подсвечивает кнопку выбранной категории и подсказывает, что список прокручивается
    function syncChips() {
      var active = null;
      Array.prototype.forEach.call(chips.querySelectorAll('.chip'), function (item) {
        var isActive = (item.getAttribute('data-cat') || 'all') === category;
        item.classList.toggle('is-active', isActive);
        if (isActive) active = item;
      });
      if (active) scrollChipIntoView(active);
      updateChipsHint();
    }

    // Активная категория должна быть видна, даже если список чипов уехал вправо
    function scrollChipIntoView(chip) {
      var left = chip.offsetLeft;
      var right = left + chip.offsetWidth;
      var viewLeft = chips.scrollLeft;
      var viewRight = viewLeft + chips.clientWidth;
      if (left < viewLeft + 8) chips.scrollLeft = Math.max(0, left - 12);
      else if (right > viewRight - 8) chips.scrollLeft = right - chips.clientWidth + 12;
    }

    // Затемнение у правого края, пока список категорий не долистан до конца
    function updateChipsHint() {
      var scrollable = chips.scrollWidth - chips.clientWidth > 2;
      var atEnd = chips.scrollLeft + chips.clientWidth >= chips.scrollWidth - 2;
      chips.classList.toggle('is-scrollable', scrollable);
      chips.classList.toggle('is-end', atEnd);
    }

    // Переключение категории: обновляем список, подсветку и адрес страницы
    function setCategory(value) {
      category = value || 'all';
      syncChips();
      render();
      updateUrlState();
    }

    function render() {
      var needle = query.trim().toLowerCase();

      var list = ALL.filter(function (product) {
        var byCategory = category === 'all' || product.category === category;
        if (!byCategory) return false;
        if (!needle) return true;

        var haystack = [product.name, product.code, product.description].join(' ').toLowerCase();
        return haystack.indexOf(needle) !== -1;
      });

      if (!ALL.length) {
        showState('Товары временно отсутствуют');
        return;
      }

      if (!list.length) {
        showState('По вашему запросу ничего не найдено');
        return;
      }

      stateBox.className = 'state is-hidden';
      stateBox.innerHTML = '';
      grid.innerHTML = list.map(cardHTML).join('');
      counter.textContent = 'Показано: ' + list.length + ' из ' + ALL.length;
      observeImages(grid);   // фото подгружаем по мере появления карточек на экране
    }

    /* ----------------------- карточка товара ----------------------- */

    // Фото товара для галереи. Основное — крупная ссылка; если её нет, берём снимок из ячейки.
    // Список: миниатюры, стрелки и счётчик появляются, когда фото больше одного.
    function productImages(product) {
      var list = [];
      var primary = imageSrcLarge(product);
      if (primary) list.push(primary);
      if (!list.length) {
        var fallback = imageVariant(product.imageSheetUrl, LARGE_SIZE);
        if (fallback) list.push(fallback);
      }
      return list;
    }

    function fillGallery(product) {
      galleryImages = productImages(product);
      galleryIndex = 0;

      var many = galleryImages.length > 1;
      galleryPrev.classList.toggle('is-hidden', !many);
      galleryNext.classList.toggle('is-hidden', !many);

      if (many) {
        galleryThumbs.innerHTML = galleryImages.map(function (src, i) {
          return '<button class="thumb' + (i === 0 ? ' is-active' : '') + '" type="button" data-index="' + i +
                 '" aria-label="Фото ' + (i + 1) + ' из ' + galleryImages.length + '"><img src="' + esc(src) + '" alt=""></button>';
        }).join('');
        galleryThumbs.classList.remove('is-hidden');
      } else {
        galleryThumbs.innerHTML = '';
        galleryThumbs.classList.add('is-hidden');
      }

      showImage(0);
    }

    // Показывает фото с номером index (по кругу) и синхронизирует подписи
    function showImage(index) {
      if (!galleryImages.length) {
        modalImage.style.display = 'none';
        modalImage.removeAttribute('src');
        modalZoom.classList.add('is-hidden');
        galleryCounter.classList.add('is-hidden');
        return;
      }

      galleryIndex = (index + galleryImages.length) % galleryImages.length;
      var many = galleryImages.length > 1;

      modalImage.style.display = '';
      modalImage.removeAttribute('src');   // чтобы событие load сработало заново
      modalImage.src = galleryImages[galleryIndex];
      modalImage.alt = (currentProduct && currentProduct.name ? currentProduct.name : '') +
                       (many ? ' — фото ' + (galleryIndex + 1) + ' из ' + galleryImages.length : '');
      if (currentProduct) modalImage.setAttribute('data-key', currentProduct.imageKey || '');
      armImageWatcher(modalImage);          // не открылась — попросим сервер

      modalZoom.classList.remove('is-hidden');
      galleryCounter.textContent = many ? (galleryIndex + 1) + ' / ' + galleryImages.length : '';
      galleryCounter.classList.toggle('is-hidden', !many);

      Array.prototype.forEach.call(galleryThumbs.querySelectorAll('.thumb'), function (btn, i) {
        btn.classList.toggle('is-active', i === galleryIndex);
      });

      if (!viewer.classList.contains('is-hidden')) updateViewer();
    }

    function stepImage(delta) {
      if (galleryImages.length < 2) return;
      showImage(galleryIndex + delta);
    }

    function fillModal(product) {
      var key = product.imageKey || '';

      modalPh.setAttribute('style', placeholderStyle(key));
      modalPh.textContent = (product.name || '?').trim().charAt(0).toUpperCase();
      modalMedia.classList.remove('has-image');

      fillGallery(product);

      modalTag.textContent = product.category || '';
      modalTitle.textContent = product.name || '';
      modalCode.textContent = product.code ? 'Артикул: ' + product.code : '';
      // «Двухслойный» — напротив артикула, только у двухслойных
      var isTwoLayer = /двухслой/i.test(product.quality || product.layers || '');
      if (modalBadge) modalBadge.classList.toggle('is-hidden', !isTwoLayer);

      modalStock.textContent = product.stock
        ? 'В наличии · ' + formatNumber(product.stock) + ' шт.'
        : 'Нет в наличии';
      modalStock.className = 'stock' + (product.stock ? '' : ' is-out');

      // Цены в строку: за 1 штуку слева, оптовая справа, подписи «за 1 шт.» / «за 20 шт.» под числами
      modalPrice.textContent = money(product.price);

      var optPrice = Number(product.price5) || 0;
      if (optPrice > 0) {
        modalPrice5.textContent = money(optPrice);
        modalPriceOptCaption.textContent = wholesaleCaption(product.price5Title);
        modalPriceOpt.classList.remove('is-hidden');
      } else {
        modalPriceOpt.classList.add('is-hidden');
      }

      // Характеристики — плитками; описание и комплектация — обычным текстом ниже
      var specs = specRows(product);
      modalSpecs.innerHTML = specs.map(function (item) {
        return '<div class="spec">' +
               '<span class="spec__icon">' + (SPEC_ICONS[item.icon] || '') + '</span>' +
               '<span class="spec__label">' + esc(item.label) + '</span>' +
               '<span class="spec__value">' + esc(item.value) + '</span></div>';
      }).join('');
      modalSpecs.className = 'specs' + (specs.length ? '' : ' is-hidden');

      var prose = proseRows(product);
      modalProse.innerHTML = prose.map(function (item) {
        return '<div class="prose"><span class="prose__label">' + esc(item.label) + '</span>' +
               '<span class="prose__text">' + esc(item.value) + '</span></div>';
      }).join('');
      modalProse.className = 'sheet__prose' + (prose.length ? '' : ' is-hidden');

      // Ссылки «поделиться» — всегда на открытый сейчас товар
      fillShare(product);
    }

    // id — код товара или ключ картинки; fromUrl — открытие по ссылке (не трогаем историю)
    function openProduct(id, fromUrl) {
      var product = findProduct(id);
      if (!product) {
        pendingProductId = id || '';   // данные ещё не загрузились — откроем после отрисовки
        return;
      }

      pendingProductId = '';
      currentProduct = product;
      fillModal(product);

      // Запоминаем, откуда пришли: после закрытия вернём фокус на эту же карточку
      lastFocused = document.activeElement && document.activeElement.focus ? document.activeElement : null;

      modal.classList.remove('is-hidden');
      document.body.style.overflow = 'hidden';
      tgBack();   // в Telegram показываем системную «Назад»

      // Фокус уводим внутрь окна, иначе Tab продолжает ходить по каталогу под ним.
      // На панель, а не на крестик: тогда рамка фокуса не бросается в глаза
      window.setTimeout(function () {
        if (modalPanel) modalPanel.focus();
      }, 30);

      if (!fromUrl) updateUrlState();
    }

    function closeModal(fromHistory) {
      modal.classList.add('is-hidden');
      viewer.classList.add('is-hidden');
      currentProduct = null;
      document.body.style.overflow = '';
      // Возвращаем фокус туда, откуда карточку открыли
      if (lastFocused && lastFocused.focus) {
        try { lastFocused.focus(); } catch (e) { /* карточка уже перерисована */ }
      }
      lastFocused = null;
      if (!fromHistory) updateUrlState();
      tgBack();
    }

    // Tab внутри открытой карточки товара не должен уходить в каталог под ней
    function trapFocus(event) {
      var focusable = modalPanel.querySelectorAll('a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])');
      if (!focusable.length) return;
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      var active = document.activeElement;
      var outside = !modalPanel.contains(active);
      if (event.shiftKey && (active === first || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    }

    function openViewer() {
      if (!galleryImages.length) return;
      updateViewer();
      viewer.classList.remove('is-hidden');
    }

    // Синхронизирует полноэкранный просмотр с текущим фото галереи
    function updateViewer() {
      var many = galleryImages.length > 1;
      viewerImage.setAttribute('src', galleryImages[galleryIndex]);
      viewerImage.alt = modalImage.alt || '';
      viewer.classList.remove('is-actual');
      viewerCounter.textContent = many ? (galleryIndex + 1) + ' / ' + galleryImages.length : '';
      viewerCounter.classList.toggle('is-hidden', !many);
      viewerPrev.classList.toggle('is-hidden', !many);
      viewerNext.classList.toggle('is-hidden', !many);
    }

    function closeViewer() {
      viewer.classList.add('is-hidden');
      viewer.classList.remove('is-actual');
      tgBack();
    }

    // Состояние в адресе страницы: категория и открытый товар.
    // Так ссылку можно отправить клиенту — каталог откроется сразу на нужной вкладке.
    // Работает только внутри Apps Script, в обычном браузере молча пропускаем.
    function updateUrlState() {
      try {
        var params = [];
        params.push('w=' + encodeURIComponent(WAREHOUSE));
        var key = KEY_BY_CATEGORY[category];
        if (key) params.push('cat=' + encodeURIComponent(key));
        if (currentProduct) params.push('product=' + encodeURIComponent(currentProduct.code || currentProduct.imageKey));

        var address = window.location.pathname + '?' + params.join('&') + (window.location.hash || '');
        window.history.replaceState(null, '', address);
      } catch (e) { /* старый браузер — не мешаем работать каталогу */ }
    }

    /* ------------------------- «Поделиться» ------------------------- */

    // Ссылка на конкретный товар: адрес приложения + склад + артикул.
    // Каталог читает ?w= и ?product= при загрузке и сам открывает эту карточку.
    function shareUrl(product) {
      var base = String(BASE_URL || '').trim();
      if (!base) {
        // Вне Apps Script (локальная проверка) — берём адрес страницы без параметров
        base = String(window.location.href || '').split('#')[0].split('?')[0];
      }
      if (!base) return '';

      var parts = ['w=' + encodeURIComponent(WAREHOUSE)];
      var id = product && (product.code || product.imageKey);
      if (id) parts.push('product=' + encodeURIComponent(id));

      return base + (base.indexOf('?') === -1 ? '?' : '&') + parts.join('&');
    }

    // Текст сообщения: название товара и ссылка
    function shareMessage(product) {
      var name = product && product.name ? String(product.name).trim() : 'Товар';
      return name + ' — СапСапыч';
    }

    // Кнопки соцсетей: у каждой свой адрес и свои параметры.
    // MAX пока не документировал публичный адрес «поделиться» — используем тот же
    // шаблон, что и его веб-виджет: max.ru/:share?text=…
    function fillShare(product) {
      var url = shareUrl(product);
      var text = shareMessage(product);
      var both = text + ' ' + url;
      // Внутри Telegram «Поделиться» ведёт на мини-приложение: получатель сразу
      // попадает в каталог на этом товаре, без экрана «Открыть ссылку?».
      // Остальные соцсети и копирование адреса — обычная веб-ссылка.
      var tgUrl = tgApp ? miniAppLink(product) : url;

      var hrefs = {
        shareVk: 'https://vk.com/share.php?url=' + encodeURIComponent(url) + '&title=' + encodeURIComponent(text),
        shareTg: 'https://t.me/share/url?url=' + encodeURIComponent(tgUrl) + '&text=' + encodeURIComponent(text),
        shareWa: 'https://wa.me/?text=' + encodeURIComponent(both),
        shareMax: 'https://max.ru/:share?text=' + encodeURIComponent(both)
      };

      Object.keys(hrefs).forEach(function (id) {
        var link = document.getElementById(id);
        if (link) link.href = hrefs[id];
      });

      if (shareCopy) {
        shareCopy.disabled = !url;
        shareCopy.classList.remove('is-done');
      }
    }

    function showToast(message) {
      if (!toast) return;
      toast.textContent = message;
      toast.classList.add('is-visible');
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(function () {
        toast.classList.remove('is-visible');
        toastTimer = 0;
      }, 2200);
    }

    // Копирование: сначала современный способ, если браузер не дал — старый через textarea
    function copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).catch(function () {
          return legacyCopy(text);
        });
      }
      return legacyCopy(text);
    }

    function legacyCopy(text) {
      return new Promise(function (resolve, reject) {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '-1000px';
        area.style.opacity = '0';
        document.body.appendChild(area);

        var ok = false;
        try {
          area.select();
          area.setSelectionRange(0, area.value.length);
          ok = document.execCommand('copy');
        } catch (e) {
          ok = false;
        }
        document.body.removeChild(area);

        if (ok) resolve();
        else reject(new Error('copy failed'));
      });
    }

    function copyShareLink() {
      // Внутри Telegram копируем ссылку мини-приложения — она открывает каталог сразу
      var url = tgApp ? miniAppLink(currentProduct) : shareUrl(currentProduct);
      if (!url) return;

      copyText(url).then(function () {
        if (shareCopy) {
          shareCopy.classList.add('is-done');
          window.setTimeout(function () { shareCopy.classList.remove('is-done'); }, 1500);
        }
        showToast('Ссылка скопирована');
      }).catch(function () {
        // Копировать не дали (браузер запретил) — показываем ссылку, её можно выделить руками
        showToast('Скопируйте ссылку: ' + url);
      });
    }

    if (shareCopy) shareCopy.addEventListener('click', copyShareLink);

    /* --------------- прямые ссылки мини-приложения (startapp) --------------- */

    // Параметр ?startapp= приходит в Telegram вместе с initData. Разрешены только
    // A-Za-z0-9_- и не длиннее 512 символов. Наш формат:
    //   vl            — склад
    //   vl_9277       — склад и карточка товара
    //   cat_sup       — категория
    //   cat_kata_vl   — категория на конкретном складе
    var startParamApplied = false;

    function parseStartParam(raw) {
      var value = String(raw || '').trim().toLowerCase();
      if (!value || value.length > 512) return null;

      var tokens = value.split(/[_\-]+/).filter(Boolean);
      if (!tokens.length) return null;

      var result = { warehouse: '', category: '', product: '', debug: false };
      var mode = '';

      for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i];
        if (token === 'debug') { result.debug = true; continue; }
        if (token === 'cat') { mode = 'cat'; continue; }
        if (token === 'bl' || token === 'vl') { result.warehouse = token; mode = ''; continue; }
        if (mode === 'cat') { result.category = token; mode = ''; continue; }
        // всё остальное считаем артикулом (у нас они числовые)
        if (/^[0-9]{2,12}$/.test(token)) result.product = token;
      }

      if (!result.warehouse && !result.category && !result.product && !result.debug) return null;
      return result;
    }

    // Диагностика мини-приложения: открывается ссылкой …?startapp=debug
    // Показывает, дошёл ли start_param и загрузился ли SDK — без консоли разработчика.
    function showTgDebug(rawParam) {
      var address = String(window.location.href || '');
      var lines = [
        'start_param (как прочитали) = ' + JSON.stringify(String(rawParam || '')),
        'из адреса (#tgWebAppData) = ' + JSON.stringify(tgStartParamFromUrl()),
        'SDK Telegram = ' + (tgApp ? 'загрузился' : 'НЕ загрузился'),
        'тема = ' + (tgApp ? (tgApp.colorScheme || '?') : '—'),
        'в адресе есть tgWebAppData = ' + (address.indexOf('tgWebAppData') >= 0 ? 'да' : 'нет'),
        'склад сейчас = ' + WAREHOUSE,
        'адрес (первые 160) = ' + address.slice(0, 160)
      ];
      var box = document.createElement('pre');
      box.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:9999;margin:0;padding:10px 12px;' +
        'background:rgba(0,21,26,.95);color:#7dd3fc;font:12px/1.45 ui-monospace,monospace;border-radius:12px;' +
        'white-space:pre-wrap;word-break:break-all;max-height:65vh;overflow:auto';
      box.textContent = lines.join('\n');
      document.body.appendChild(box);
    }

    // Сообщаем серверу, что именно Telegram передал приложению. Нужно, чтобы
    // разбирать случаи вида «кнопка ведёт на Владивосток, а открывается Балашиха»
    // по фактам с устройства, а не догадками. Данные пользователя не отправляем.
    var tgReported = false;
    function tgReportContext() {
      if (tgReported) return;
      tgReported = true;

      var address = String(window.location.href || '');
      var params = [];
      var hash = address.indexOf('#') >= 0 ? address.slice(address.indexOf('#') + 1).split('&') : [];
      for (var i = 0; i < hash.length; i++) {
        var eq = hash[i].indexOf('=');
        if (eq > 0) params.push(hash[i].slice(0, eq));
      }

      var payload = {
        href: address.slice(0, 120),
        query: String(window.location.search || '').slice(0, 120),
        hashParams: params.join(','),
        startParam: tgStartParam(),
        sdk: tgApp ? 'есть' : 'нет',
        platform: tgApp && tgApp.platform ? tgApp.platform : '—',
        warehouse: WAREHOUSE,
        ua: String(navigator.userAgent || '').slice(0, 90)
      };

      try {
        apiCall('diag', { d: JSON.stringify(payload) }, null, null);
      } catch (e) { /* диагностика не должна мешать работе */ }
    }

    // Склад и категория применяются до первой отрисовки, товар — после загрузки данных
    function applyStartState() {
      if (startParamApplied) return false;
      var parsed = parseStartParam(tgStartParam());
      if (!parsed) return false;

      startParamApplied = true;

      if (parsed.debug) {
        showTgDebug(tgStartParam());
        return false;   // склад не трогаем — открываем как обычно
      }

      if (parsed.warehouse && parsed.warehouse !== WAREHOUSE) {
        WAREHOUSE = parsed.warehouse;
        WAREHOUSE_TITLE = { bl: 'Балашиха', vl: 'Владивосток' }[WAREHOUSE] || WAREHOUSE;
        ALL = [];
        imageCache = {};
        requestedKeys = {};
        pendingKeys = [];
        retryKeys = [];
        if (retryTimer) { window.clearTimeout(retryTimer); retryTimer = 0; }
      }
      if (parsed.category) {
        var chosen = categoryFromKey(parsed.category);
        if (chosen) category = chosen;
      }
      if (parsed.product) pendingProductId = parsed.product;
      return true;
    }

    // Если SDK пришёл позже, чем стартовал каталог, ссылку всё равно применяем.
    // Важно: смену склада здесь надо делать через switchWarehouse — он сбрасывает
    // данные прошлого склада и запрашивает заново. Просто поменять WAREHOUSE нельзя:
    // на экране остался бы каталог Балашихи с подписью Владивостока.
    function applyStartParam() {
      if (!tgApp || startParamApplied || !booted) return;

      var parsed = parseStartParam(tgStartParam());
      if (!parsed) return;
      startParamApplied = true;

      if (parsed.warehouse && parsed.warehouse !== WAREHOUSE) {
        switchWarehouse(parsed.warehouse);
        if (parsed.category) {
          var chosenCategory = categoryFromKey(parsed.category);
          if (chosenCategory) { category = chosenCategory; syncChips(); }
        }
        if (parsed.product) pendingProductId = parsed.product;
        return;
      }

      if (parsed.category) {
        var chosen = categoryFromKey(parsed.category);
        if (chosen) { category = chosen; syncChips(); render(); }
      }
      if (parsed.product) openProduct(parsed.product, true);
    }

    // Ссылка на товар (или на склад) внутри Telegram — сразу мини-приложение
    function miniAppLink(product) {
      var tokens = [WAREHOUSE || 'bl'];
      var id = product && (product.code || product.imageKey);
      if (id) tokens.push(String(id).replace(/[^A-Za-z0-9]/g, ''));
      return 'https://t.me/' + BOT_USERNAME + '/' + MINI_APP_NAME +
        '?startapp=' + encodeURIComponent(tokens.join('_'));
    }

    // Из ссылки принимаем и ключ (?cat=sup), и русское название (?cat=Сапборды)
    function categoryFromKey(value) {      var raw = String(value || '').trim();
      if (!raw) return '';

      var lower = raw.toLowerCase();
      if (CATEGORY_BY_KEY[lower]) return CATEGORY_BY_KEY[lower];

      var names = ['Сапборды', 'Катамараны', 'Каяки', 'Аксессуары', 'Автономные отопители', 'Паруса'];
      for (var i = 0; i < names.length; i++) {
        if (names[i].toLowerCase() === lower) return names[i];
      }
      return '';
    }

    // Применяет параметры из адреса: сначала категория, потом открытый товар
    function applyLocationParams(location) {
      var params = (location && location.parameter) || {};

      // Склад из адреса (?w=vl). На Apps Script его уже учёл сервер, поэтому
      // сработает только если значения расходятся (статическая сборка, смена ссылки).
      var wantedWarehouse = String(params.w || '').toLowerCase();
      if (wantedWarehouse && wantedWarehouse !== WAREHOUSE && (wantedWarehouse === 'bl' || wantedWarehouse === 'vl')) {
        WAREHOUSE = wantedWarehouse;
        WAREHOUSE_TITLE = { bl: 'Балашиха', vl: 'Владивосток' }[WAREHOUSE] || WAREHOUSE;
        ALL = [];
        imageCache = {};
        requestedKeys = {};
        pendingKeys = [];
        retryKeys = [];
        if (retryTimer) { window.clearTimeout(retryTimer); retryTimer = 0; }
      }

      var chosen = categoryFromKey(params.cat);
      if (chosen && chosen !== category) {
        category = chosen;
        syncChips();
        if (booted) render();
      }

      if (params.product) openProduct(params.product, true);
    }

    // Параметры берём из адреса страницы: она отдаётся напрямую, а не во фрейме,
    // поэтому адрес доступен и его можно менять через history.replaceState.
    function readLocationParams() {
      var params = {};
      var search = String(window.location.search || '').replace(/^\?/, '');
      if (!search) return params;
      var parts = search.split('&');
      for (var i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        var eq = parts[i].indexOf('=');
        var name = eq > 0 ? parts[i].slice(0, eq) : parts[i];
        var value = eq > 0 ? parts[i].slice(eq + 1) : '';
        try { params[decodeURIComponent(name)] = decodeURIComponent(value.replace(/\+/g, ' ')); } catch (e) { /* пропускаем битое */ }
      }
      return params;
    }

    function restoreFromUrl() {
      try {
        applyLocationParams({ parameter: readLocationParams() });

        window.addEventListener('popstate', function () {
          applyLocationParams({ parameter: readLocationParams() });
        });
        return true;
      } catch (e) {
        return false;   // без истории страница просто работает как обычно
      }
    }

    /* -------------------- добор картинок порциями -------------------- */

    // Обновляет все картинки с этим ключом: и в сетке, и в открытой карточке товара
    function setCardImage(key, dataUrl) {
      var images = document.querySelectorAll('img[data-key]');
      for (var i = 0; i < images.length; i++) {
        var img = images[i];
        if (img.getAttribute('data-key') !== key) continue;
        if (isImageLoaded(img) && img.getAttribute('src') !== dataUrl) continue;   // фото уже на месте

        disarmImageWatcher(img);
        img.setAttribute('data-queued', '1');
        img.style.display = '';
        img.src = dataUrl;
      }
    }

    // Картинка уже показана?
    function isImageLoaded(img) {
      return !!img && img.complete && img.naturalWidth > 0;
    }

    // Прямая ссылка может не только ошибиться, но и «зависнуть»: браузер держит
    // запрос открытым, события error не приходит. Поэтому у каждой запрошенной
    // картинки есть таймер: не дождались за IMAGE_TIMEOUT_MS — просим сервер.
    // Картинку при этом не прячем: она может догрузиться сама.
    function armImageWatcher(img) {
      if (!img || isImageLoaded(img)) return;
      if (img.getAttribute('data-watch') === '1') return;

      var key = img.getAttribute('data-key');
      if (!key) return;

      img.setAttribute('data-watch', '1');
      img.supTimer = window.setTimeout(function () {
        img.removeAttribute('data-watch');
        if (isImageLoaded(img)) return;
        queueImage(key);
      }, IMAGE_TIMEOUT_MS);
    }

    function disarmImageWatcher(img) {
      if (!img) return;
      if (img.supTimer) { window.clearTimeout(img.supTimer); img.supTimer = null; }
      img.removeAttribute('data-watch');
    }

    // Начинаем загрузку конкретной картинки (data-src -> src)
    function startImage(img) {
      if (!img || img.getAttribute('data-queued') === '1') return;

      var src = img.getAttribute('data-src');
      if (!src) return;

      img.setAttribute('data-queued', '1');
      img.src = src;
      armImageWatcher(img);
    }

    var imageObserver = null;

    // Подгружает фото, когда карточка подходит к экрану: сто тяжёлых запросов
    // сразу браузер не тянет, а Google отвечает на такую пачку блокировкой.
    function observeImages(root) {
      var scope = root || document;
      var images = scope.querySelectorAll('img[data-key]');
      for (var i = 0; i < images.length; i++) {
        var img = images[i];
        if (isImageLoaded(img) || img.getAttribute('data-queued') === '1') continue;

        if (typeof IntersectionObserver === 'undefined') {
          startImage(img);   // старый браузер — грузим как раньше
          continue;
        }
        if (!imageObserver) {
          imageObserver = new IntersectionObserver(function (entries) {
            for (var e = 0; e < entries.length; e++) {
              if (!entries[e].isIntersecting) continue;
              startImage(entries[e].target);
              imageObserver.unobserve(entries[e].target);
            }
          }, { rootMargin: '500px 0px' });
        }
        imageObserver.observe(img);
      }
    }

    // Запускает вызовы сервера, пока есть очередь и свободные места
    function pumpImages() {
      while (batchRunning < IMAGE_PARALLEL && pendingKeys.length) startBatch();
    }

    function startBatch() {
      var keys = pendingKeys.splice(0, IMAGE_BATCH);
      if (!keys.length) return;

      batchRunning++;
      apiCall('images', { w: WAREHOUSE, keys: keys.join('|') }, function (data) {
        finishBatch(keys, (data && data.images) || null);
      }, function () {
        finishBatch(keys, null);
      });
    }

    function finishBatch(keys, images) {
      batchRunning = Math.max(0, batchRunning - 1);

      for (var i = 0; i < keys.length; i++) {
        var dataUrl = images && images[keys[i]];
        if (dataUrl) {
          imageCache[keys[i]] = dataUrl;
          setCardImage(keys[i], dataUrl);
        } else if (retryKeys.indexOf(keys[i]) === -1) {
          retryKeys.push(keys[i]);   // не отдалось — попробуем ещё раз после паузы
        }
      }

      // Повторяем с паузой, чтобы не долбить сервер, если он занят сборкой ссылок.
      // Число попыток ограничено, поэтому «вечного» цикла не будет.
      if (retryKeys.length && !retryTimer) {
        retryTimer = window.setTimeout(function () {
          retryTimer = 0;
          var again = retryKeys.splice(0);
          for (var j = 0; j < again.length; j++) {
            var key = again[j];
            if (imageCache[key]) continue;
            var tries = requestedKeys[key] || 0;
            if (tries >= IMAGE_MAX_TRIES) continue;
            requestedKeys[key] = tries + 1;
            if (pendingKeys.indexOf(key) === -1) pendingKeys.push(key);
          }
          pumpImages();
        }, 2500);
      }

      pumpImages();   // следующая порция
    }

    // Ставит картинку в очередь на добор через сервер
    function queueImage(key) {
      if (!key || !key.length || imageCache[key]) return;

      var tries = requestedKeys[key] || 0;
      if (tries >= IMAGE_MAX_TRIES) return;

      requestedKeys[key] = tries + 1;
      if (pendingKeys.indexOf(key) === -1) pendingKeys.push(key);
      pumpImages();
    }

    /* ------------------------- загрузка данных ------------------------- */

    // Данные теперь приходят по JSONP, поэтому проверять google.script не нужно
    function googleReady() {
      return true;
    }

    function applyProducts(products) {
      ALL = Array.isArray(products) ? products : [];
      writeCache(ALL);
      buildChips();
      syncWarehouses();
    }

    // Убираем с экрана всё от прошлого склада: товары, счётчик, категории.
    // Нужно, чтобы под шкалой загрузки не висел старый каталог, пока грузится новый.
    function clearCatalog() {
      ALL = [];
      if (grid) grid.innerHTML = '';
      if (counter) counter.textContent = '';
      if (chips) chips.innerHTML = '';
      if (stateBox) {
        stateBox.className = 'state is-hidden';
        stateBox.innerHTML = '';
      }
      window.scrollTo(0, 0);
    }

    // silent = true: фоновое обновление, уже показанный каталог не сбрасываем
    function refreshProducts(silent) {
      if (!googleReady()) {
        loader.classList.add('is-hidden');
        showState('Откройте страницу по ссылке опубликованного веб-приложения Google Apps Script.');
        return;
      }

      if (!silent) {
        clearCatalog();   // чистое поле: пока нет новых данных — ни одного товара на экране
        startLoader();
      }

      apiCall('products', { w: WAREHOUSE, force: silent ? 0 : 1 }, function (data) {
        var products = (data && data.products) || [];
        var scrollY = window.scrollY;
        applyProducts(products);
        syncChips();         // активная категория могла прийти из ссылки
        render();
        if (silent) window.scrollTo(0, scrollY);
        finishLoader();
        if (pendingProductId) openProduct(pendingProductId, true);
      }, function (error) {
        if (silent) return;   // при фоновом обновлении старые данные лучше ошибки
        var message = error && error.message ? error.message : 'неизвестная ошибка';
        loader.classList.add('is-hidden');
        showState('Не удалось загрузить каталог.<span class="state__hint">' + esc(message) + '</span>');
      });
    }

    function boot() {
      var start = function () {
        if (booted) return;
        booted = true;

        var cached = readCache();

        if (cached) {
          // Мгновенный показ из кэша браузера, без обращения к Google
          ALL = cached.products;
          buildChips();        // категории — по данным этого склада, а не из HTML
          syncChips();         // активная категория могла прийти из ссылки
          syncWarehouses();
          render();
          loader.classList.add('is-hidden');
          if (pendingProductId) openProduct(pendingProductId, true);
          if (Date.now() - cached.time > CACHE_TTL_MS) refreshProducts(true);
          return;
        }

        refreshProducts(false);
      };

      // Категорию из ссылки читаем до первой отрисовки, иначе мелькнёт «Все».
      // Ссылка мини-приложения (?startapp=…) приоритетнее: если она есть, адрес
      // страницы уже не нужен — Telegram передал состояние внутри себя.
      // SDK грузится асинхронно, поэтому сначала коротко ждём его: иначе первый
      // запрос уйдёт за складом по умолчанию (Балашиха) даже при ссылке на Владивосток.
      var proceed = function () {
        if (applyStartState()) {
          syncWarehouses();
          start();
          return;
        }

        // Если Apps Script не ответит за 400 мс — стартуем как обычно.
        if (restoreFromUrl()) window.setTimeout(start, 400);
        else start();

        window.setTimeout(tgReportContext, 1500);
      };

      // Внутри Telegram ждём SDK (там есть start_param), в браузере стартуем сразу.
      if (tgLooksLikeTelegram()) tgWaitForSdk(proceed, 1200);
      else proceed();
    }

    /* --------------------------- события --------------------------- */

    // Картинка загрузилась — прячем буквенную заглушку, фото ложится на белый фон.
    // События load/error не всплывают, поэтому слушаем на фазе перехвата.
    document.addEventListener('load', function (event) {
      var target = event.target;
      if (target && target.tagName === 'IMG' && target.parentElement) {
        disarmImageWatcher(target);
        target.parentElement.classList.add('has-image');
      }
    }, true);

    // Картинка не загрузилась — прячем её и просим сервер отдать фото в base64
    document.addEventListener('error', function (event) {
      var target = event.target;
      if (!target || target.tagName !== 'IMG') return;
      disarmImageWatcher(target);
      target.style.display = 'none';
      queueImage(target.getAttribute('data-key'));
    }, true);

    searchInput.addEventListener('input', function () {
      query = searchInput.value;
      render();
    });

    chips.addEventListener('click', function (event) {
      var chip = event.target.closest('.chip');
      if (!chip) return;
      setCategory(chip.getAttribute('data-cat') || 'all');
    });

    // Открытие карточки товара: клик по фото, по названию или по кнопке «Подробнее»
    grid.addEventListener('click', function (event) {
      var trigger = event.target.closest('[data-open]');
      if (!trigger) return;
      if (event.target.closest('a')) return;   // по ссылкам ходим как обычно
      event.preventDefault();
      openProduct(trigger.getAttribute('data-open'), false);
    });

    // Закрытие карточки: крестик, кнопка «Закрыть», клик по затемнению
    modal.addEventListener('click', function (event) {
      if (event.target.closest('[data-close]')) closeModal(false);
    });

    modalZoom.addEventListener('click', openViewer);
    modalImage.addEventListener('click', openViewer);

    // Галерея: миниатюры и стрелки
    galleryThumbs.addEventListener('click', function (event) {
      var thumb = event.target.closest('.thumb');
      if (!thumb) return;
      showImage(Number(thumb.getAttribute('data-index')) || 0);
    });
    galleryPrev.addEventListener('click', function () { stepImage(-1); });
    galleryNext.addEventListener('click', function () { stepImage(1); });

    // Свайп по фото: влево — следующее, вправо — предыдущее
    function bindSwipe(element) {
      var startX = 0;
      var startY = 0;
      var tracking = false;
      element.addEventListener('touchstart', function (event) {
        if (event.touches.length !== 1) return;
        tracking = true;
        startX = event.touches[0].clientX;
        startY = event.touches[0].clientY;
      }, { passive: true });
      element.addEventListener('touchend', function (event) {
        if (!tracking) return;
        tracking = false;
        var touch = event.changedTouches[0];
        if (!touch) return;
        var dx = touch.clientX - startX;
        var dy = touch.clientY - startY;
        if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy)) stepImage(dx < 0 ? 1 : -1);
      }, { passive: true });
    }
    bindSwipe(modalMedia);
    bindSwipe(viewer);

    // Просмотр фото: клик по изображению — показать 100%, клик по фону — закрыть,
    // отдельная кнопка в углу тоже закрывает
    viewer.addEventListener('click', function (event) {
      if (event.target === viewerImage) {
        viewer.classList.toggle('is-actual');
        return;
      }
      closeViewer();
    });

    viewerClose.addEventListener('click', function (event) {
      event.stopPropagation();
      closeViewer();
    });

    viewerPrev.addEventListener('click', function (event) {
      event.stopPropagation();
      stepImage(-1);
    });
    viewerNext.addEventListener('click', function (event) {
      event.stopPropagation();
      stepImage(1);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Tab' || event.keyCode === 9) {
        if (!modal.classList.contains('is-hidden')) { trapFocus(event); return; }
      }
      // Стрелки листают галерею, когда открыта карточка товара
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        var inModal = !modal.classList.contains('is-hidden');
        var inViewer = !viewer.classList.contains('is-hidden');
        if (inModal || inViewer) {
          if (viewer.classList.contains('is-actual')) return;   // в режиме 100% стрелки прокручивают фото
          event.preventDefault();
          stepImage(event.key === 'ArrowLeft' ? -1 : 1);
          return;
        }
      }
      if (event.key !== 'Escape' && event.keyCode !== 27) return;
      if (document.querySelector('.contact.is-open')) { closeContactMenus(); return; }
      if (!viewer.classList.contains('is-hidden')) { closeViewer(); return; }
      if (!modal.classList.contains('is-hidden')) closeModal(false);
    });

    // Подсказка прокрутки категорий обновляется при прокрутке и смене размера окна
    chips.addEventListener('scroll', updateChipsHint);

    // В узком поле телефона длинный плейсхолдер обрезается — подбираем текст под ширину
    function tuneSearchPlaceholder() {
      if (!searchInput) return;
      var narrow = window.innerWidth < 520;
      searchInput.setAttribute('placeholder', narrow ? 'Поиск' : 'Название или артикул');
    }
    window.addEventListener('resize', function () {
      updateChipsHint();
      tuneSearchPlaceholder();
    });
    tuneSearchPlaceholder();

    // Данные обновляются автоматически: свежий кэш живёт 3 минуты, дальше каталог
    // перезапрашивает таблицу сам. Кнопки ручного обновления покупателю не нужна.

    /* ------------------- кнопка «Связаться» ------------------- */

    // Кнопка с выбором мессенджера в карточке товара
    document.getElementById('modalContactSlot').innerHTML = contactHTML('contact--up');

    document.addEventListener('click', function (event) {
      var toggle = event.target.closest('.contact__toggle');
      if (toggle) {
        event.preventDefault();
        toggleContactMenu(toggle);
        return;
      }
      // пункт списка — ссылка откроется сама, список просто закрываем
      if (event.target.closest('.contact-menu__item')) {
        closeContactMenus();
        return;
      }
      if (!event.target.closest('.contact-menu')) closeContactMenus();
    });

    boot();
  })();
  