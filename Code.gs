/**
 * ============================================================================
 *  САПСАПЫЧ КАТАЛОГ — СЕРВЕРНАЯ ЧАСТЬ (Google Apps Script)
 * ----------------------------------------------------------------------------
 *  Файлы проекта: Code.gs (этот файл) + Index.html (внешний вид каталога).
 *
 *  Данные: Google Таблица «ПРАЙС ЛИСТ БАЛАШИХА», лист "Сапборды база данных":
 *    A — артикул (код товара)
 *    B — наименование
 *    C — характеристики прайса (приложением НЕ используется)
 *    D — изображение (картинка ВНУТРИ ячейки — CellImage, а не ссылка)
 *    E — остатки            (число; 0 = нет в наличии)
 *    F — цена за 1 шт.      (число; у отсутствующих — текст «НЕТ В НАЛИЧИИ»)
 *    G — длина, см          H — ширина, см        I — толщина, см
 *    J — давление, PSI      K — вес упаковки, кг  L — максимальная нагрузка, кг
 *    M — комплектация       N — категория
 *    O — описание           P — многослойность
 *
 *  Шапка прайса занимает первые строки, данные начинаются там, где впервые
 *  встречается ненулевой остаток с ценой, — эта строка ищется автоматически
 *  (findFirstDataIndex_), поэтому вставка/удаление строк сверху ничего не ломает.
 *  Товары с остатком <= 0 и с ценой «НЕТ В НАЛИЧИИ» в каталог не попадают.
 *
 *  ПОЧЕМУ БЫСТРО (v3):
 *    1. getProducts() отдаёт только текстовые данные + прямые ссылки на картинки.
 *    2. Картинки грузит браузер посетителя: параллельно, лениво, с кэшированием.
 *    3. Если прямая ссылка Google недоступна, страница добирает такие фото
 *       через getImages() — порциями по IMAGE_BATCH_LIMIT штук.
 * ============================================================================
 */

/**
 * Склады каталога. У каждого своя таблица и свой лист с товарами.
 * Ключ склада используется в ссылке: ?w=bl или ?w=vl.
 */
var WAREHOUSES = {
  bl: {
    title: 'Балашиха',
    label: 'Склад Балашиха',
    spreadsheetId: '1QkjndLDjBSg1iaA_MNFvqO6psQT5HfdRQUbtNPFi0nE',
    sheet: 'Сапборды',
    aliases: ['Сапборды', 'Сапборды база данных'],
    // Подпись оптовой цены для витрины. В Балашихе опт считается от 20 штук
    wholesaleTitle: 'Цена от 20 шт.',
    // Все листы, которые показывает витрина. Категория берётся из названия листа,
    // поэтому «Катамараны», «Каяки» и «Аксессуары» попадают в свои фильтры.
    sheets: [
      { name: 'Сапборды', aliases: ['Сапборды', 'Сапборды база данных'], category: 'Сапборды' },
      { name: 'Катамараны', aliases: ['Катамараны'], category: 'Катамараны' },
      { name: 'Каяки, байдарки, лодки', aliases: ['Каяки, байдарки, лодки', 'Каяки,байдарки,лодки', 'Каяки'], category: 'Каяки' },
      { name: 'Аксессуары для SUP', aliases: ['Аксессуары для SUP', 'Аксессуары'], category: 'Аксессуары' },
      { name: 'Автономные отопители', aliases: ['Автономные отопители', 'Отопители'], category: 'Отопители' }
    ]
  },
  vl: {
    title: 'Владивосток',
    label: 'Склад Владивосток',
    spreadsheetId: '1jzYsHXjRLZ5W7YLzAwjKA4kDIEdLa6WCsvr2U2HTS3I',
    sheet: 'Сапборды',
    aliases: ['Сапборды'],
    // Во Владивостоке оптовая цена — от 5 штук
    wholesaleTitle: 'Цена от 5 шт.',
    sheets: [
      { name: 'Сапборды', aliases: ['Сапборды'], category: 'Сапборды' },
      { name: 'Автономные отопители', aliases: ['Автономные отопители', 'Отопители'], category: 'Отопители' }
    ]
  }
};

/** Склад по умолчанию — если в ссылке не указан */
var DEFAULT_WAREHOUSE = 'bl';

/** Как склад можно назвать в ссылке (?w=…) */
var WAREHOUSE_ALIASES = {
  bl: 'bl', b: 'bl', 'балашиха': 'bl', balashiha: 'bl',
  vl: 'vl', v: 'vl', 'владивосток': 'vl', vladivostok: 'vl'
};

/** ID таблицы основного склада (используется служебными выгрузками) */
var SPREADSHEET_ID = WAREHOUSES[DEFAULT_WAREHOUSE].spreadsheetId;

/** Имя листа основного склада */
var SHEET_NAME = WAREHOUSES[DEFAULT_WAREHOUSE].sheet;

/** Прежние названия листа основного склада — на случай переименования */
var SHEET_ALIASES = WAREHOUSES[DEFAULT_WAREHOUSE].aliases;

/**
 * Ключ склада из значения в ссылке.
 * @param {string} key значение параметра w
 * @return {string} ключ склада ('bl' или 'vl')
 */
function resolveWarehouse_(key) {
  var raw = String(key || '').trim().toLowerCase();
  return WAREHOUSE_ALIASES[raw] || DEFAULT_WAREHOUSE;
}

/** Настройки склада по ключу. @return {Object} */
function warehouseConfig_(key) {
  return WAREHOUSES[resolveWarehouse_(key)];
}

/**
 * Листы склада, которые показывает витрина.
 * Если в настройках склада списка нет — работаем как раньше, с одним листом.
 * @param {string} key ключ склада
 * @return {Array<Object>} [{name, aliases, category}]
 */
function warehouseSheets_(key) {
  var config = warehouseConfig_(key);
  if (config.sheets && config.sheets.length) return config.sheets;
  return [{ name: config.sheet, aliases: config.aliases || [config.sheet], category: '' }];
}

/** Строка с данными, если автопоиск не сработал */
var FIRST_DATA_ROW = 3;

/** Сколько первых строк просматривать при поиске шапки и начала данных */
var HEADER_SCAN_ROWS = 40;

/**
 * Столбцы ищутся ПО НАЗВАНИЮ из шапки, а не по номеру: порядок столбцов можно менять,
 * добавлять новые и убирать ненужные — приложение продолжит работать.
 * Здесь «смысл поля» → правило, по которому узнаётся название столбца.
 */
var COLUMN_PATTERNS = {
  code: /^(артикул|код)$/i,
  name: /^(название|наименование|товар)$/i,
  brand: /^бренд/i,
  image: /^(фото|изображение)$/i,
  stock: /остат/i,
  price: /цена\s*за\s*1/i,
  // Оптовая цена: подходит любой вариант шапки — «Цена от 5 шт.», «Цена от 20 шт.» и т. п.
  price5: /цена\s*от\s*\d+/i,
  length: /^длина/i,
  width: /^ширина/i,
  thickness: /толщин/i,
  pressure: /давлен/i,
  weight: /вес/i,
  load: /нагрузк/i,
  equipment: /комплектац/i,
  // «Категория» — это ПОДкатегория внутри листа (сейчас только у «Аксессуары для SUP»).
  // Категория товара всегда берётся из названия листа, столбец её не подменяет.
  subcategory: /категор/i,
  description: /^описан/i,
  quality: /^(качество|многослойность)/i,
  // Характеристики автономных отопителей: у сапбордов таких столбцов нет,
  // поэтому лишних полей у досок не появляется.
  material: /^материал/i,                   // «Материал выхода»: пластик / алюминий / металл
  heaterType: /^тип/i,                      // «Тип»: переносной / стояночный
                                            // (без \b: в JS кириллица не входит в \w, граница слова не сработает)
  outlets: /^количество\s*выход/i,          // «Количество выходов»
  power: /^мощност/i,                       // «Мощность, кВт»
  supply: /^питани/i,                       // «Питание»: 12V / 24V / 220V
  availability: /^наличие/i,
  exclusion: /^(исключени|скрыт)/i,
  specs: /^характеристик/i
};

/**
 * Как отдавать картинки:
 *   'auto'  — в списке прямые ссылки, а недоступные добираются через getImages().
 *   'url'   — только прямые ссылки (самый быстрый вариант).
 *   'embed' — скачивать картинки на сервере и встраивать base64 (медленно, но надёжно).
 */
var IMAGES_MODE = 'auto';

/** Сколько картинок отдавать за один вызов getImages() */
var IMAGE_BATCH_LIMIT = 6;

/**
 * Размер, в котором сервер скачивает фото для запасного варианта.
 * Одна и та же ссылка Google отдаёт картинку любого масштаба, а «-rj»
 * перекодирует тяжёлый PNG в лёгкий JPEG: 2 МБ → 90 КБ. Без этого
 * фото из Балашихи (PNG по 1,8 МБ) не проходили лимит и не доезжали до клиента.
 */
var IMAGE_FALLBACK_SIZE = 'w800-rj';

/** Максимальный размер одной встраиваемой картинки, байт */
var MAX_IMAGE_BYTES = 2500 * 1024;

/** Максимум картинок за один вызов в режиме 'embed' */
var MAX_EMBEDDED_IMAGES = 80;

/** Общий бюджет встроенных картинок (символов base64) в режиме 'embed' */
var IMAGE_BUDGET_CHARS = 8 * 1000 * 1000;

/** Сколько секунд держать в кэше карту «ключ картинки → ссылка» (ускоряет загрузку каталога) */
var IMAGE_INDEX_TTL = 1800;

/**
 * Карта фото приходит из скрипта прайса: там кнопка «📷 Фото: синхронизировать
 * по папке» обходит папку на Диске и отдаёт карту «артикул → fileId|версия»
 * через своё веб-приложение. Листов и файлов в таблицах для этого не нужно.
 * Если адрес не ответил — работаем по старой карте DRIVE_PHOTOS из Photos.gs.
 */
var PHOTO_FEED_URL = 'https://script.google.com/macros/s/AKfycbwleiS1PUb24T5TxTNqkY5SSyFkjt7MKrjA2eKrBXGsRU2dzvRfNC8drmVAETER0UlEEQ/exec';
var PHOTO_FEED_TOKEN = 'pht7k4m2wq9xz5v3';
var PHOTO_FEED_TTL = 300;

/** Если getValues() не вернул ни одной картинки — читаем столбец D по ячейкам, но только для небольших листов */
var MAX_FALLBACK_SCAN_ROWS = 300;

/**
 * КАТЕГОРИИ.
 * В прайсе нет отдельного столбца с категорией, поэтому она вычисляется по правилам.
 * Порядок проверок важен:
 *   1) в названии есть «каяк / kayak / лодка» — каяк;
 *   2) в НАЗВАНИИ есть аксессуарное слово — аксессуар;
 *      (проверяем только название: у сапбордов в комплектации перечислены весло,
 *       рюкзак, насос, лиш, чехол — по описанию они бы попали в аксессуары);
 *   3) длина от 250 см (столбец G) или слова «сап/sup/доск/борд» в названии — сапборд;
 *   4) всё остальное — аксессуар.
 *
 * Категория нужна только как запасной вариант: основной источник — столбец N.
 */
var ACCESSORY_PRICE_LIMIT = 3000;

/** Слова-признаки аксессуара — проверяются ТОЛЬКО в названии товара */
var ACCESSORY_WORDS = [
  'чехол', 'насос', 'весл', 'сумка', 'лиш', 'футляр', 'гермомешок', 'жилет',
  'коврик', 'удлинитель', 'стропа', 'держатель', 'креплен', 'крепёж',
  'ремкомплект', 'ремонт', 'лопат', 'сидень', 'заглушк', 'клапан', 'манжет',
  'двигател', 'мотор', 'подставк', 'док'
];


/**
 * Ключ служебной диагностики. Открыв <адрес приложения>/exec?diag=КЛЮЧ, можно получить
 * JSON с тем, что видит сервер (сколько товаров, есть ли ссылки на фото и т. п.).
 * Обычным посетителям эта ветка недоступна. Пустая строка — диагностика выключена.
 */
var DIAG_TOKEN = 'st7k2p9wq4mz8x3v';


/**
 * Точка входа веб-приложения: отдаёт HTML-страницу каталога.
 * @param {Object} e параметры запроса
 * @return {HtmlOutput|TextOutput}
 */
function doGet(e) {
  var params = (e && e.parameter) || {};
  var warehouse = resolveWarehouse_(params.w);
  var config = warehouseConfig_(warehouse);

  // ============ Публичный API для страницы, отданной напрямую ============
  // Когда страница приходит через ContentService (без iframe), google.script.run
  // недоступен. Поэтому данные отдаём JSONP: тег <script> обходит CORS.
  //   ?api=products&w=vl&cb=fn — список товаров
  //   ?api=images&w=vl&keys=a|b&cb=fn — фото по ключам
  if (params.api) {
    var apiName = String(params.api);
    var payload = { error: 'неизвестный api: ' + apiName };

    if (apiName === 'ping') payload = { ok: true, at: new Date().toISOString() };
    else if (apiName === 'products') payload = { warehouse: warehouse, products: getProducts(warehouse, String(params.force || '') === '1') };
    else if (apiName === 'images') payload = { images: getImages(String(params.keys || '').split('|').filter(function (k) { return k; }), warehouse) };
    else if (apiName === 'diag') {
      var incoming = {};
      try { incoming = JSON.parse(String(params.d || '{}')); } catch (e) { incoming = {}; }
      recordClientDiag(incoming);
      payload = { ok: true };
    }

    var body = JSON.stringify(payload);
    var callback = String(params.cb || '').replace(/[^A-Za-z0-9_.$]/g, '');
    if (callback) {
      return ContentService
        .createTextOutput(callback + '(' + body + ')')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
  }


  // Служебная диагностика: /exec?diag=КЛЮЧ[&w=vl]
  if (DIAG_TOKEN && params.diag === DIAG_TOKEN) {
    // /exec?diag=КЛЮЧ&photos=Имя листа[&w=vl][&book=ID] — выгрузка ссылок на картинки внутри ячеек.
    // Нужна потому, что Sheets API такие картинки не отдаёт вообще, а Apps Script — да.
    if (params.photos) return buildPhotoList_(params.photos, warehouse, params.book);
    // /exec?diag=КЛЮЧ&images=1[&w=vl] — все ссылки на фото каталога (для проверки загрузки)
    if (params.images) return buildImageDump_(warehouse);
    // /exec?diag=КЛЮЧ&products=1[&w=vl][&force=1] — весь список товаров (для проверки витрины).
    // force=1 — перечитать карту фото из листа «Фото», не глядя в кэш.
    if (params.products) {
      return jsonOut_({
        warehouse: warehouseConfig_(warehouse).title,
        products: getProducts(warehouse, String(params.force || '') === '1')
      });
    }
    // /exec?diag=КЛЮЧ&getimages=ключ1|ключ2 — проверка запасной загрузки фото
    if (params.getimages) return jsonOut_(checkGetImages_(String(params.getimages), warehouse));
    // Проверка: можно ли отдать HTML напрямую, без обёртки HtmlService и iframe.
    // Если да — приложение увидит адрес верхней страницы (а значит и start_param).
    if (params.hostingtest) {
      var testHtml = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>hosting test</title></head>'
        + '<body style="font:14px monospace;padding:12px"><div id="out">…</div>'
        + '<script>'
        + 'var lines = [];'
        + 'lines.push("hash=" + (location.hash || "(пусто)"));'
        + 'lines.push("search=" + (location.search || "(пусто)"));'
        + 'lines.push("origin=" + location.origin);'
        + 'lines.push("top===self=" + (window.top === window.self));'
        + 'lines.push("telegra=" + (typeof window.Telegram));'
        + 'document.getElementById("out").textContent = lines.join(" | ");'
        + '<\/script></body></html>';
      return ContentService.createTextOutput(testHtml).setMimeType(ContentService.MimeType.HTML);
    }

    // /exec?diag=КЛЮЧ&client=1 — что приложение сообщило о параметрах запуска
    if (params.client) return jsonOut_(readClientDiag_());
    return buildDiagnostics_(warehouse);
  }

  var baseUrl = ScriptApp.getService().getUrl();
  var template = HtmlService.createTemplateFromFile('Index');
  template.warehouse = warehouse;           // ключ склада: 'bl' или 'vl'
  template.warehouseTitle = config.title;   // название для интерфейса
  template.baseUrl = baseUrl;               // адрес этого приложения
  template.apiUrl = baseUrl;                // данные (?api=…) живут там же
  // Категории именно этого склада: чипы должны быть верными ещё до загрузки товаров,
  // иначе на Владивостоке видны категории, которых там нет.
  template.categories = [];
  var localSheets = warehouseSheets_(warehouse);
  for (var c = 0; c < localSheets.length; c++) {
    var categoryName = localSheets[c].category || categoryFromSheetName_(localSheets[c].name);
    if (categoryName && template.categories.indexOf(categoryName) === -1) template.categories.push(categoryName);
  }
  // Готовые ссылки-вкладки: собираем на сервере, чтобы они работали даже до загрузки скриптов
  template.warehouses = [];
  for (var key in WAREHOUSES) {
    if (!WAREHOUSES.hasOwnProperty(key)) continue;
    template.warehouses.push({
      key: key,
      title: WAREHOUSES[key].title,
      url: baseUrl + (key === DEFAULT_WAREHOUSE ? '' : '?w=' + encodeURIComponent(key))
    });
  }

  // Страницу отдаём напрямую через ContentService, а не через HtmlService.
  // Причина: HtmlService заворачивает приложение в iframe на чужом домене, и тогда
  // Telegram-параметры (start_param, initData) до приложения не доходят, а сверху
  // висит плашка «приложение создано пользователем Google Apps Script».
  // При прямой отдаче страница верхнеуровневая: hash с данными Telegram читается,
  // SDK работает полностью, плашки нет. Данные приходят через JSONP (?api=…),
  // потому что google.script.run существует только внутри HtmlService.
  // Аварийный откат старого поведения: добавить в адрес ?classic=1.
  var rendered = template.evaluate()
    .setTitle('САПСАПЫЧ КАТАЛОГ — ' + config.label)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .getContent();

  // Прямая отдача HTML не годится: ContentService помечает ответ как text/plain,
  // и браузер показывает исходник вместо страницы. Поэтому по умолчанию работаем
  // через HtmlService (с iframe), а прямой вариант оставлен для проверок (?raw=1).
  if (String(params.raw || '') === '1') {
    return ContentService.createTextOutput(rendered).setMimeType(ContentService.MimeType.HTML);
  }

  return HtmlService.createHtmlOutput(rendered)
    .setTitle('САПСАПЫЧ КАТАЛОГ — ' + config.label)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}


/** Ответ в виде JSON. @return {TextOutput} */
function jsonOut_(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data, null, 2))
    .setMimeType(ContentService.MimeType.JSON);
}


/**
 * Приложение при открытии в Telegram сообщает, что ему передал клиент.
 * Храним последние 5 отчётов в свойствах скрипта — этого хватает, чтобы разобрать
 * случаи вида «кнопка ведёт на Владивосток, а открывается Балашиха».
 * Данные пользователя не пишем: только параметры запуска и тип клиента.
 * @param {Object} payload отчёт клиента
 * @return {Object} {ok:true}
 */
function recordClientDiag(payload) {
  try {
    var props = PropertiesService.getScriptProperties();
    var stored = [];
    try { stored = JSON.parse(props.getProperty('CLIENT_DIAG') || '[]'); } catch (e) { stored = []; }

    stored.unshift({
      at: new Date().toISOString(),
      data: payload || {}
    });
    props.setProperty('CLIENT_DIAG', JSON.stringify(stored.slice(0, 5)));
  } catch (error) {
    // диагностика не должна ломать открытие витрины
  }
  return { ok: true };
}

/**
 * Отдаёт отчёты приложения (для служебного адреса ?diag=КЛЮЧ&client=1).
 * @return {Object} последние отчёты клиента
 */
function readClientDiag_() {
  var props = PropertiesService.getScriptProperties();
  var raw = props.getProperty('CLIENT_DIAG') || '[]';
  var parsed = [];
  try { parsed = JSON.parse(raw); } catch (e) { parsed = []; }
  return { clientDiag: parsed };
}

/**
 * Служебная проверка запасной загрузки фото: вызывает getImages() для указанных
 * ключей и возвращает, что удалось скачать.
 * @param {string} keysText ключи через «|»
 * @param {string} warehouseKey склад
 * @return {Object}
 */
function checkGetImages_(keysText, warehouseKey) {
  var started = new Date().getTime();
  var keys = keysText.split('|').filter(function (item) { return item; });
  var images = getImages(keys, warehouseKey);

  var report = [];
  for (var i = 0; i < keys.length; i++) {
    var dataUrl = images[keys[i]] || '';
    report.push({
      key: keys[i],
      got: !!dataUrl,
      kb: dataUrl ? Math.round((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4 / 1024) : 0,
      type: dataUrl ? dataUrl.slice(5, dataUrl.indexOf(';')) : '',
      dataUrl: dataUrl   // сам файл — только для служебной проверки по ключу diag
    });
  }
  return { ms: new Date().getTime() - started, requested: keys.length, got: report.filter(function (r) { return r.got; }).length, results: report };
}

/**
 * Служебная выгрузка всех ссылок на фото каталога — чтобы проверить,
 * что каждая картинка открывается и сколько она весит.
 * @param {string} warehouseKey склад
 * @return {TextOutput} JSON
 */
function buildImageDump_(warehouseKey) {
  var warehouse = resolveWarehouse_(warehouseKey);
  var products = getProducts(warehouse);
  var list = [];
  for (var i = 0; i < products.length; i++) {
    list.push({
      code: products[i].code,
      name: products[i].name,
      url: products[i].imageUrl || '',
      key: products[i].imageKey
    });
  }
  return jsonOut_({ warehouse: warehouseConfig_(warehouse).title, count: list.length, images: list });
}


/**
 * Служебная выгрузка ссылок на картинки внутри ячеек для произвольного листа книги.
 * Возвращает по каждой строке: номер, артикул, название, категорию и ссылку на фото.
 *
 * @param {string} sheetName имя листа
 * @return {TextOutput} JSON
 */
function buildPhotoList_(sheetName, warehouseKey, bookId) {
  var config = warehouseConfig_(resolveWarehouse_(warehouseKey));
  // bookId — служебный параметр diag: посмотреть картинки в любой доступной книге
  var spreadsheet = SpreadsheetApp.openById(bookId ? String(bookId) : config.spreadsheetId);
  var sheet = spreadsheet.getSheetByName(sheetName);

  if (!sheet) {
    return jsonOut_({
      error: 'Лист не найден: ' + sheetName,
      sheets: spreadsheet.getSheets().map(function (s) { return s.getName(); })
    });
  }

  var lastRow = sheet.getLastRow();
  if (lastRow < 1) return jsonOut_({ error: 'Лист пуст: ' + sheetName });

  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();

  // Столбец с картинками ищем по шапке (листы отличаются порядком столбцов),
  // если не нашли — берём D, как в базе.
  var imageCol = findHeaderColumn_(values, /изображен|фото/i);
  if (imageCol < 0) imageCol = 3;   // по умолчанию столбец D («Фото»)

  // Значения столбца с картинками: сначала пакетно, при неудаче — по одной ячейке
  var imageColumn = [];
  for (var i = 0; i < lastRow; i++) imageColumn.push([values[i][imageCol]]);
  var anyImage = false;
  for (var a = 0; a < imageColumn.length; a++) {
    if (isCellImage_(imageColumn[a][0])) { anyImage = true; break; }
  }
  if (!anyImage) {
    for (var j = 0; j < lastRow; j++) {
      imageColumn[j][0] = sheet.getRange(j + 1, imageCol + 1).getValue();
    }
  }

  var rows = [];
  var withImage = 0;
  for (var k = 0; k < lastRow; k++) {
    var cell = imageColumn[k][0];
    var has = isCellImage_(cell);
    var url = '';
    if (has) {
      withImage++;
      try {
        url = cell.getContentUrl();
      } catch (err) {
        url = 'ОШИБКА: ' + err;
      }
    }
    rows.push({
      row: k + 1,
      hasImage: has,
      urlLength: url.length,
      imageUrl: url,
      values: values[k]
    });
  }

  return jsonOut_({
    sheet: sheetName,
    spreadsheetTitle: spreadsheet.getName(),
    imageColumn: imageCol + 1,
    rows: rows.length,
    withImage: withImage,
    data: rows
  });
}


/**
 * Номер столбца по тексту шапки. Ищем в первых шести строках листа,
 * потому что шапка бывает не в первой строке.
 * @return {number} индекс столбца (0 — A) или -1, если не нашли
 */
function findHeaderColumn_(values, pattern) {
  var limit = Math.min(values.length, 6);
  for (var r = 0; r < limit; r++) {
    var row = values[r] || [];
    for (var c = 0; c < row.length; c++) {
      if (pattern.test(String(row[c]))) return c;
    }
  }
  return -1;
}



/**
 * Служебный отчёт о том, что видит сервер: список товаров, категории и ссылки на фото.
 * Нужен для проверки, открываются ли прямые ссылки на картинки у анонимных посетителей.
 * @return {TextOutput} JSON
 */
function buildDiagnostics_(warehouseKey) {
  var warehouse = resolveWarehouse_(warehouseKey);
  var config = warehouseConfig_(warehouse);
  var timings = {};
  var mark = function (name, startedAt) { timings[name] = new Date().getTime() - startedAt; };

  var t = new Date().getTime();
  var sheet = getSheet_(warehouse);
  mark('getSheet', t);

  t = new Date().getTime();
  var lastRow = sheet.getLastRow();
  mark('getLastRow', t);

  // Чтение всех столбцов с данными (как делает приложение)
  t = new Date().getTime();
  var map = getColumnMap_(sheet);
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var all = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  mark('getValues_all', t);

  var imageIndex = map.image ? map.image - 1 : -1;
  var cellImagesInAll = 0;
  for (var i = 0; i < all.length; i++) {
    if (imageIndex >= 0 && isCellImage_(all[i][imageIndex])) cellImagesInAll++;
  }
  timings.cellImagesInGetValues = cellImagesInAll;
  timings.columns = map;

  // Сколько строк помечено в столбце «Наличие» — по нему приложение решает, показывать товар
  var availabilityCounts = { 'Да': 0, 'Нет': 0, 'пусто': 0 };
  for (var a = 0; a < all.length; a++) {
    var availabilityText = map.availability ? toText_(all[a][map.availability - 1]).toLowerCase() : '';
    if (availabilityText === 'да') availabilityCounts['Да']++;
    else if (availabilityText === 'нет') availabilityCounts['Нет']++;
    else availabilityCounts['пусто']++;
  }

  // Сколько товаров двухслойные — в приложении у них значок
  var qualityCounts = { 'Двухслойный': 0, 'Однослойный': 0, 'пусто': 0 };
  for (var q = 0; q < all.length; q++) {
    var qualityText = map.quality ? toText_(all[q][map.quality - 1]) : '';
    if (/двухслой/i.test(qualityText)) qualityCounts['Двухслойный']++;
    else if (/однослой/i.test(qualityText)) qualityCounts['Однослойный']++;
    else qualityCounts['пусто']++;
  }

  // Сколько строк скрыто «Да» в столбце «Исключение»
  var excludedCount = 0;
  var excludedCodes = [];
  for (var x = 0; x < all.length; x++) {
    if (map.exclusion && isExclusionValue_(all[x][map.exclusion - 1])) {
      excludedCount++;
      var excludedCode = map.code ? toText_(all[x][map.code - 1]) : '';
      if (excludedCode && excludedCodes.length < 50) excludedCodes.push(excludedCode);
    }
  }

  // Итог по правилам приоритета: сколько строк показывается, сколько скрыто и почему
  var visibility = { shown: 0, excluded: 0, unavailable: 0, noStock: 0 };
  var rowsForVisibility = readAllRows_(warehouse);
  for (var v = 0; v < rowsForVisibility.length; v++) {
    var reason = productVisibility_(rowsForVisibility[v]);
    if (reason === 'shown') visibility.shown++;
    else if (reason === 'excluded') visibility.excluded++;
    else if (reason === 'unavailable') visibility.unavailable++;
    else visibility.noStock++;
  }

  // Чтение без столбца с фото — проверяем, не в нём ли тормоз
  t = new Date().getTime();
  if (imageIndex > 0) sheet.getRange(1, 1, lastRow, imageIndex).getValues();
  if (imageIndex >= 0 && imageIndex + 2 <= lastCol) {
    sheet.getRange(1, imageIndex + 2, lastRow, lastCol - imageIndex - 1).getValues();
  }
  mark('getValues_withoutPhoto', t);

  // Точечное чтение столбца с фото по ячейкам — как в резервном пути
  t = new Date().getTime();
  var cellImagesInCells = 0;
  if (imageIndex >= 0) {
    var range = sheet.getRange(1, imageIndex + 1, lastRow, 1);
    for (var j = 0; j < lastRow; j++) {
      if (isCellImage_(range.getCell(j + 1, 1).getValue())) cellImagesInCells++;
    }
  }
  mark('cellByCell_photo', t);
  timings.cellImagesInCellByCell = cellImagesInCells;
  timings.rows = lastRow;

  // Полный путь приложения
  var indexInCache = !!CacheService.getScriptCache().get('imgIndex:' + warehouse + ':' + config.spreadsheetId);
  t = new Date().getTime();
  var products = getProducts(warehouse);
  mark('getProducts_total', t);
  timings.imageIndexWasInCache = indexInCache;

  var withImageUrl = 0;
  var byCategory = {};
  var samples = [];
  for (var k = 0; k < products.length; k++) {
    var product = products[k];
    if (product.imageUrl) {
      withImageUrl++;
      if (samples.length < 3) {
        samples.push({
          code: product.code,
          name: product.name,
          urlLength: product.imageUrl.length,
          url: product.imageUrl
        });
      }
    }
    byCategory[product.category] = (byCategory[product.category] || 0) + 1;
  }

  return ContentService
    .createTextOutput(JSON.stringify({
      warehouse: config.title,
      sheet: config.sheet,
      imagesMode: IMAGES_MODE,
      products: products.length,
      withImageUrl: withImageUrl,
      categories: byCategory,
      availability: availabilityCounts,
      quality: qualityCounts,
      excluded: excludedCount,
      excludedCodes: excludedCodes,
      visibility: visibility,
      timingsMs: timings,
      imageSamples: samples
    }, null, 2))
    .setMimeType(ContentService.MimeType.JSON);
}


/**
 * Список товаров для витрины: только текст и ссылки на картинки — без тяжёлых данных.
 *
 * @return {Array<Object>} [{category, code, name, description, imageKey, imageUrl,
 *                           image, stock, price}, ...]
 */
function getProducts(warehouseKey, force) {
  var warehouse = resolveWarehouse_(warehouseKey);
  var rows = readAllRows_(warehouse);
  // Ссылки на фото берём из кэша: собрать их заново стоит ~0,3 с на товар.
  // force=true (кнопка «Обновить данные») пересобирает индекс заново.
  // Индекс картинок из таблицы — только из кэша: пересборка стоит ~0,3 с на товар,
  // а это лишь запасной источник (основной — карта фото из скрипта прайса).
  var imageIndex = getImageIndex_(false, rows, warehouse);
  var photoMap = getPhotoMap_(!!force);   // карта фото из скрипта прайса (или Photos.gs)
  var products = [];
  var urls = [];   // параллельный массив: ссылка на картинку для каждого товара

  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!isProductRow_(row)) continue;   // нет в наличии (столбец «Наличие»)

    // Категория листа («Каяки, байдарки, лодки» → «Каяки») надёжнее угадывания по названию
    var sheetCategory = row.sheetCategory || categoryFromSheetName_(row.sheetName);

    var sheetImageUrl = imageIndex[makeImageKey_(row, warehouse)] || getRowImageUrl_(row);
    // Фото с Диска надёжнее: внутренние ссылки таблицы Google блокирует пачками
    var driveUrl = drivePhotoUrlFromMap_(photoMap, row.code);
    var imageUrl = driveUrl || sheetImageUrl;
    urls.push(imageUrl);

    products.push({
      warehouse: warehouse,
      sheet: row.sheetName,               // лист, с которого пришёл товар
      // Категория — ТОЛЬКО по названию листа. Столбец «Категория» в таблице —
      // это подкатегория (например, «Вёсла» внутри листа «Аксессуары для SUP»),
      // на фильтр категорий он не влияет.
      category: sheetCategory || detectCategory_(row.name, row.price, row.length),
      subcategory: row.subcategory,       // подкатегория внутри листа, может быть пустой
      code: row.code,
      name: row.name || row.code,
      brand: row.brand,                   // «Бренд» — пока в карточке не используется
      description: row.description,       // описание
      equipment: row.equipment,           // комплектация
      quality: row.quality,               // «Двухслойный» / «Однослойный»
      layers: row.quality,                // старое имя поля
      length: row.length,                 // длина, см
      width: row.width,                   // ширина, см
      thickness: row.thickness,           // толщина, см
      pressure: row.pressure,             // давление, PSI
      weight: row.weight,                 // вес упаковки, кг
      load: row.load,                     // максимальная нагрузка, кг
      material: row.material,             // материал выхода (отопители)
      heaterType: row.heaterType,         // тип: переносной / стояночный
      outlets: row.outlets,               // количество выходов
      power: row.power,                   // мощность, кВт
      supply: row.supply,                 // питание: 12V / 24V / 220V
      price5: row.price5,                 // оптовая цена («Цена от 20 шт.»)
      // Подпись опта берём по складу: в Балашихе «от 20 шт.», во Владивостоке «от 5 шт.»
      price5Title: warehouseConfig_(warehouse).wholesaleTitle || row.price5Title,
      availability: row.availability,     // «Да» / «Нет»
      imageKey: makeImageKey_(row, warehouse),
      imageUrl: imageUrl,                 // что ставить в плитку
      imageSheetUrl: sheetImageUrl,       // запасная ссылка — внутренняя ссылка таблицы
      image: '',
      stock: row.stock,
      price: row.price
    });
  }

  // Режим 'embed': сразу скачиваем картинки на сервере и встраиваем их как base64
  if (IMAGES_MODE === 'embed') {
    var embedded = embedImages_(uniqueUrls_(urls).slice(0, MAX_EMBEDDED_IMAGES));
    for (var j = 0; j < products.length; j++) {
      var dataUrl = embedded[urls[j]];
      if (dataUrl) products[j].image = dataUrl;
    }
  }

  return products;
}


/**
 * Отдаёт картинки в base64 для конкретных товаров.
 * Вызывается со страницы только для тех карточек, у которых не открылась прямая
 * ссылка, — поэтому за один вызов запрашивается не больше IMAGE_BATCH_LIMIT штук.
 *
 * @param {Array<string>} keys ключи картинок (imageKey из getProducts)
 * @return {Object<string, string>} {ключ: 'data:image/...;base64,...'}
 */
function getImages(keys, warehouseKey) {
  if (!keys || !keys.length) return {};

  var warehouse = resolveWarehouse_(warehouseKey);
  var wanted = keys.slice(0, IMAGE_BATCH_LIMIT);
  var index = getImageIndex_(false, null, warehouse);
  var fetched = fetchImages_(wanted, index);

  var got = 0;
  for (var i = 0; i < wanted.length; i++) {
    if (fetched[wanted[i]]) got++;
  }

  // Не скачалось ничего — возможно, ссылки в кэше успели протухнуть.
  if (!got) {
    index = getImageIndex_(true, null, warehouse);
    fetched = fetchImages_(wanted, index);
  }

  return fetched;
}


/**
 * Прогрев кэша ссылок на фото. Если повесить эту функцию на триггер «по времени»
 * (например, каждые 15 минут), посетители вообще не будут ждать сборку ссылок.
 * Создать триггер: в редакторе Apps Script → «Триггеры» → функция warmCache,
 * событие «По времени», интервал «Каждые 15 минут».
 * @return {string} отчёт для журнала
 */
function warmCache() {
  var started = new Date().getTime();
  var parts = [];
  for (var key in WAREHOUSES) {
    if (!WAREHOUSES.hasOwnProperty(key)) continue;
    var rows = readAllRows_(key);
    var index = getImageIndex_(true, rows, key);
    parts.push(WAREHOUSES[key].title + ' — ' + Object.keys(index).length);
  }
  var report = 'Кэш ссылок обновлён за ' + (new Date().getTime() - started) + ' мс · ' + parts.join(', ');
  Logger.log(report);
  return report;
}


/**
 * Проверка «из редактора»: выберите функцию testGetProducts и нажмите Run.
 * В журнале будет: начало данных, количество товаров по категориям, время ответа,
 * работа getImages() и пример прямой ссылки на картинку.
 */
function testGetProducts() {
  var started = new Date().getTime();
  var products = getProducts();
  var listMs = new Date().getTime() - started;

  var withImage = 0;
  var withDescription = 0;
  var withEquipment = 0;
  var withSize = 0;
  var withLayers = 0;
  var byCategory = {};
  for (var i = 0; i < products.length; i++) {
    if (products[i].imageUrl || products[i].image) withImage++;
    if (products[i].description) withDescription++;
    if (products[i].equipment) withEquipment++;
    if (products[i].length) withSize++;
    if (products[i].layers) withLayers++;
    var category = products[i].category;
    byCategory[category] = (byCategory[category] || 0) + 1;
  }

  var rowsForLog = readRows_();
  for (var k = 0; k < rowsForLog.length; k++) {
    if (rowsForLog[k].category) categoryFromSheet++;
  }

  Logger.log('Начало данных: строка ' + findStartRowNumber_() + ' листа «' + SHEET_NAME + '»');
  Logger.log('Режим картинок: ' + IMAGES_MODE);
  Logger.log('Товаров в каталоге: ' + products.length + ', из них с картинкой: ' + withImage);
  Logger.log('Категория заполнена в таблице у ' + categoryFromSheet + ' строк из ' + rowsForLog.length);
  Logger.log('Категории в каталоге: ' + JSON.stringify(byCategory));
  Logger.log('Заполнено в каталоге: описание ' + withDescription + ', комплектация ' + withEquipment +
             ', габариты ' + withSize + ', многослойность ' + withLayers);
  Logger.log('Время getProducts (то, что ждёт посетитель): ' + listMs + ' мс');

  if (!products.length) {
    Logger.log('Пусто. Проверьте остатки в столбце E и цены в столбце F.');
    return;
  }

  var first = products[0];
  Logger.log('Первый товар: ' + JSON.stringify({
    category: first.category,
    code: first.code,
    name: first.name,
    stock: first.stock,
    price: first.price,
    size: first.length + '×' + first.width + '×' + first.thickness,
    pressure: first.pressure,
    weight: first.weight,
    load: first.load,
    layers: first.layers,
    description: first.description ? first.description.slice(0, 60) + '…' : '',
    equipment: first.equipment ? first.equipment.slice(0, 60) + '…' : '',
    imageKey: first.imageKey,
    imageUrlLength: first.imageUrl ? first.imageUrl.length : 0
  }, null, 2));

  var keys = products.slice(0, 3).map(function (p) { return p.imageKey; });
  var t2 = new Date().getTime();
  var images = getImages(keys);
  var gotKeys = Object.keys(images);
  Logger.log('getImages для ' + keys.length + ' ключей: ' + (new Date().getTime() - t2) + ' мс, ' +
             'получено картинок: ' + gotKeys.length +
             (gotKeys.length ? ' (размер первой: ' + images[gotKeys[0]].length + ' симв.)' : ''));

  if (first.imageUrl) {
    Logger.log('Прямая ссылка на фото первого товара — откройте её в браузере в режиме инкогнито, ' +
               'чтобы проверить доступ для анонимных посетителей:');
    Logger.log(first.imageUrl);
  } else {
    Logger.log('У первого товара нет ссылки на картинку — проверьте, что фото вставлено как «Изображение в ячейке».');
  }
}


/* ==========================================================================
 *  ЧТЕНИЕ ЛИСТА
 * ========================================================================== */

/**
 * Читает лист и возвращает «сырые» строки с товарами (без фильтра по остаткам).
 * @param {string} warehouseKey ключ склада
 * @param {string=} sheetName конкретный лист; без него — основной лист склада
 * @return {Array<Object>}
 */
function readRows_(warehouseKey, sheetName) {
  var sheet;
  try {
    sheet = getSheet_(warehouseKey, sheetName);
  } catch (e) {
    if (sheetName) return [];      // дополнительного листа нет — просто нет товаров
    throw e;                        // основного листа нет — это ошибка настройки
  }
  var lastRow = sheet.getLastRow();
  if (lastRow < 1) return [];

  var map = getColumnMap_(sheet);
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var start = findFirstDataIndex_(values, map);
  var numRows = lastRow - start;
  var imageValues = readImageColumn_(sheet, values, start, numRows, map);
  var realSheetName = sheet.getName();
  var sheetCategory = categoryFromSheetName_(realSheetName);

  // Значение ячейки по смыслу столбца: столбца нет — пустая строка
  var pick = function (row, key) {
    var index = map[key];
    return index ? row[index - 1] : '';
  };

  var rows = [];
  for (var i = start; i < values.length; i++) {
    var row = values[i];
    var code = toText_(pick(row, 'code'));
    var name = toText_(pick(row, 'name'));
    if (!code && !name) continue;   // пустая строка листа

    var priceText = toText_(pick(row, 'price'));
    rows.push({
      index: i,                                         // 0-based индекс в листе, строка листа = index + 1
      code: code,
      name: name,
      brand: toText_(pick(row, 'brand')),
      stock: toNumber_(pick(row, 'stock')),
      price: toNumber_(priceText),
      priceText: priceText,
      price5: toNumber_(pick(row, 'price5')),
      price5Title: map.price5Title || '',
      length: toNumber_(pick(row, 'length')),
      width: toNumber_(pick(row, 'width')),
      thickness: toNumber_(pick(row, 'thickness')),
      pressure: toNumber_(pick(row, 'pressure')),
      weight: toNumber_(pick(row, 'weight')),
      load: toNumber_(pick(row, 'load')),
      equipment: toText_(pick(row, 'equipment')),
      // подкатегория — только для внутреннего деления внутри листа («Аксессуары для SUP»)
      subcategory: toText_(pick(row, 'subcategory')),
      description: toText_(pick(row, 'description')),
      quality: toText_(pick(row, 'quality')),           // «Двухслойный» / «Однослойный»
      layers: toText_(pick(row, 'quality')),            // старое имя поля, оставлено для совместимости
      material: toText_(pick(row, 'material')),         // материал выхода (отопители)
      heaterType: toText_(pick(row, 'heaterType')),     // тип: переносной / стояночный
      outlets: toNumber_(pick(row, 'outlets')),         // количество выходов
      power: toNumber_(pick(row, 'power')),             // мощность, кВт
      supply: toText_(pick(row, 'supply')),             // питание: 12V / 24V / 220V
      availability: toText_(pick(row, 'availability')), // «Да» / «Нет»
      exclusion: toText_(pick(row, 'exclusion')),       // «+» — скрыть из каталога
      cell: imageValues[i - start],
      sheetName: realSheetName,                         // с какого листа строка
      sheetCategory: sheetCategory                      // категория листа
    });
  }
  return rows;
}

/**
 * Читает ВСЕ листы склада и складывает строки в один список.
 * @param {string} warehouseKey ключ склада
 * @return {Array<Object>}
 */
function readAllRows_(warehouseKey) {
  var list = warehouseSheets_(warehouseKey);
  var all = [];
  for (var i = 0; i < list.length; i++) {
    var rows = readRows_(warehouseKey, list[i].name);
    for (var r = 0; r < rows.length; r++) all.push(rows[r]);
  }
  return all;
}

/**
 * Ищет первую строку с товаром: есть код, ненулевой остаток и цена с цифрами.
 * Так каталог не зависит от того, сколько строк занимает шапка прайса.
 * @param {Array<Array<*>>} values значения с первой строки листа
 * @return {number} 0-based индекс строки
 */
function findFirstDataIndex_(values, map) {
  var limit = Math.min(values.length, HEADER_SCAN_ROWS);
  var codeIdx = map && map.code ? map.code - 1 : 0;
  var priceIdx = map && map.price ? map.price - 1 : 0;
  var stockIdx = map && map.stock ? map.stock - 1 : 0;
  var availIdx = map && map.availability ? map.availability - 1 : -1;

  for (var i = 0; i < limit; i++) {
    var row = values[i] || [];
    var code = toText_(row[codeIdx]);
    var priceText = toText_(row[priceIdx]);
    var stock = toNumber_(row[stockIdx]);
    var availability = availIdx >= 0 ? toText_(row[availIdx]) : '';
    var priceLooksReal = /[0-9]/.test(priceText) && !isUnavailable_(priceText) && stock > 0;
    var marked = /^(да|нет)$/i.test(availability);
    if (code && (priceLooksReal || marked)) return i;
  }

  return Math.min(FIRST_DATA_ROW - 1, Math.max(0, values.length - 1));
}

/** Номер строки листа, с которой начинаются данные (для журнала). @return {number} */
function findStartRowNumber_() {
  var sheet = getSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 1) return 0;
  var map = getColumnMap_(sheet);
  var values = sheet.getRange(1, 1, lastRow, Math.max(sheet.getLastColumn(), 1)).getValues();
  return findFirstDataIndex_(values, map) + 1;
}

/**
 * Возвращает лист с товарами.
 * @param {string} warehouseKey ключ склада
 * @param {string=} sheetName нужный лист; без него — основной лист склада
 * @return {Sheet}
 */
function getSheet_(warehouseKey, sheetName) {
  var config = warehouseConfig_(warehouseKey);
  var ss = config.spreadsheetId ? SpreadsheetApp.openById(config.spreadsheetId) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Не удалось открыть таблицу склада ' + config.title + '.');

  var wanted = sheetName || config.sheet;
  var list = warehouseSheets_(warehouseKey);
  var entry = null;
  for (var e = 0; e < list.length; e++) {
    var aliases = list[e].aliases || [list[e].name];
    if (list[e].name === wanted || aliases.indexOf(wanted) !== -1) { entry = list[e]; break; }
  }
  var candidates = entry ? (entry.aliases || [entry.name]) : [wanted];

  var sheet = null;
  for (var i = 0; i < candidates.length && !sheet; i++) {
    sheet = ss.getSheetByName(candidates[i]);
  }

  // На случай переименования основного листа: ищем лист, где в шапке есть «Артикул» и «Наличие»
  if (!sheet && !sheetName) {
    var sheets = ss.getSheets();
    for (var s = 0; s < sheets.length && !sheet; s++) {
      var lastCol = Math.min(Math.max(sheets[s].getLastColumn(), 1), 30);
      var head = sheets[s].getRange(1, 1, 1, lastCol).getValues()[0].join(' ').toLowerCase();
      if (head.indexOf('артикул') !== -1 && head.indexOf('наличие') !== -1) sheet = sheets[s];
    }
  }

  if (!sheet) {
    var names = ss.getSheets().map(function (sh) { return sh.getName(); });
    throw new Error('Лист «' + wanted + '» не найден в таблице склада ' + config.title + '. Листы: ' + names.join(', '));
  }
  return sheet;
}

/**
 * Карта «смысл поля → номер столбца», собранная по названиям в шапке.
 * Шапка ищется в первых строках листа: это строка, где есть и код товара, и цена.
 * @param {Sheet} sheet лист с товарами
 * @return {Object<string, number>} номера столбцов (1 — A); 0, если столбца нет
 */
function getColumnMap_(sheet) {
  var lastRow = Math.max(sheet.getLastRow(), 1);
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var scanRows = Math.min(lastRow, 10);
  var values = sheet.getRange(1, 1, scanRows, lastCol).getValues();

  var headerRow = 0;
  for (var r = 0; r < values.length; r++) {
    var text = values[r].join(' ').toLowerCase();
    if (/артикул|код/.test(text) && /цена/.test(text)) { headerRow = r; break; }
  }
  var header = values[headerRow] || [];

  var map = { headerRow: headerRow + 1, rowCount: lastRow, colCount: lastCol };
  for (var key in COLUMN_PATTERNS) {
    if (!COLUMN_PATTERNS.hasOwnProperty(key)) continue;
    var pattern = COLUMN_PATTERNS[key];
    var found = 0;
    for (var c = 0; c < header.length; c++) {
      if (pattern.test(toText_(header[c]))) { found = c + 1; break; }
    }
    map[key] = found;
  }

  // Если «Цена за 1 шт.» не нашлась, берём первый столбец, в названии которого есть «цена»
  if (!map.price) {
    for (var c2 = 0; c2 < header.length; c2++) {
      if (/цена/i.test(toText_(header[c2]))) { map.price = c2 + 1; break; }
    }
  }
  // Название столбца оптовой цены как оно написано в таблице («Цена от 20 шт.») —
  // приложение показывает его дословно, поэтому менять шапку можно без правки кода
  map.price5Title = map.price5 ? toText_(header[map.price5 - 1]).replace(/\s+/g, ' ').trim() : '';
  return map;
}

/**
 * Читает значения столбца с картинками начиная со строки данных.
 * Обычно getValues() сам возвращает объекты CellImage. Если их там нет —
 * читаем по одной ячейке (медленнее, поэтому только для небольших листов).
 * @return {Array<*>}
 */
function readImageColumn_(sheet, values, start, numRows, map) {
  var imageCol = map && map.image ? map.image : 0;
  var column = [];
  for (var i = start; i < values.length; i++) {
    column.push(imageCol ? values[i][imageCol - 1] : '');
  }

  var hasCellImage = column.some(isCellImage_);
  if (hasCellImage || !imageCol || numRows > MAX_FALLBACK_SCAN_ROWS) return column;

  var range = sheet.getRange(start + 1, imageCol, numRows, 1);
  var single = [];
  for (var j = 0; j < numRows; j++) {
    single.push(range.getCell(j + 1, 1).getValue());
  }
  return single;
}

/** Ссылка на картинку строки: CellImage или обычная ссылка в ячейке. @return {string} */
function getRowImageUrl_(row) {
  if (isCellImage_(row.cell)) return getCellImageUrl_(row.cell);
  var text = toText_(row.cell);
  return /^https?:\/\//i.test(text) ? text : '';
}

/** Ключ картинки: артикул + номер строки листа. @return {string} */
function makeImageKey_(row, warehouseKey) {
  var base = row.code || ('row' + (row.index + 1));
  // лист входит в ключ: один и тот же артикул может быть на нескольких листах
  return resolveWarehouse_(warehouseKey) + ':' + (row.sheetName || '') + ':' + base + '@' + (row.index + 1);
}

/** В цене написано «НЕТ В НАЛИЧИИ»? @return {boolean} */
function isUnavailable_(priceText) {
  return /нет\s*в\s*налич/i.test(priceText || '');
}


/* ==========================================================================
 *  КАРТИНКИ
 * ========================================================================== */

/**
 * Собирает карту «ключ картинки → ссылка» для товаров, которые попадут в каталог.
 * Важно: каждое обращение к CellImage.getContentUrl() стоит около 0,3 секунды,
 * поэтому ссылки собираются только для товаров в наличии и кладутся в кэш.
 * @param {Array<Object>} rows строки листа
 * @return {Object<string, string>}
 */
function buildImageIndex_(rows, warehouseKey) {
  var warehouse = resolveWarehouse_(warehouseKey);
  var index = {};
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!isProductRow_(row)) continue;   // у отсутствующих товаров ссылки не спрашиваем
    var url = getRowImageUrl_(row);
    if (url) index[makeImageKey_(row, warehouse)] = url;
  }
  return index;
}

/**
 * Карта «ключ картинки → ссылка»: из кэша скрипта или собранная заново.
 * @param {boolean} force пересобрать, не глядя в кэш
 * @param {Array<Object>} rows строки листа (чтобы не читать лист дважды)
 * @return {Object<string, string>}
 */
function getImageIndex_(force, rows, warehouseKey) {
  var warehouse = resolveWarehouse_(warehouseKey);
  var cache = CacheService.getScriptCache();
  var cacheKey = 'imgIndex:' + warehouse + ':' + warehouseConfig_(warehouse).spreadsheetId;

  if (!force) {
    var raw = cache.get(cacheKey);
    if (raw) {
      try { return JSON.parse(raw); } catch (e) { /* кэш битый — пересоберём */ }
    }
  }

  var index = buildImageIndex_(rows || readAllRows_(warehouse), warehouse);
  var json = JSON.stringify(index);
  if (json.length < 90000) {   // у CacheService лимит 100 КБ на ключ
    cache.put(cacheKey, json, IMAGE_INDEX_TTL);
  }
  return index;
}

/**
 * ПОЧЕМУ строка показывается или скрывается. Правила применяются по порядку,
 * сверху вниз — первое сработавшее и решает:
 *
 *   1. «Исключение» = «Да»  -> СКРЫТ. Высший приоритет: перебивает «Наличие»
 *                              (даже «Да» и положительный остаток).
 *   2. «Наличие» = «Нет»    -> СКРЫТ.
 *   3. «Наличие» = «Да»     -> ПОКАЗАН (даже если остаток 0).
 *   4. «Наличие» пусто      -> старое правило: остаток > 0 и цена не «НЕТ В НАЛИЧИИ».
 *
 * «Исключение» = «Нет» или пусто ничего не скрывает — решение принимает «Наличие».
 *
 * @param {Object} row строка листа
 * @return {string} 'excluded' | 'unavailable' | 'shown' | 'no-stock'
 */
function productVisibility_(row) {
  if (isExclusionValue_(row.exclusion)) return 'excluded';   // 1. приоритет выше «Наличия»

  var availability = toText_(row.availability).toLowerCase();
  if (availability === 'нет' || availability === 'no') return 'unavailable';   // 2.
  if (availability === 'да' || availability === 'yes') return 'shown';         // 3.

  return (row.stock > 0 && !isUnavailable_(row.priceText)) ? 'shown' : 'no-stock';   // 4.
}

/**
 * Попадёт ли строка в каталог (с учётом приоритетов из productVisibility_).
 * @return {boolean}
 */
function isProductRow_(row) {
  return productVisibility_(row) === 'shown';
}

/**
 * Значение столбца «Исключение» означает «скрыть товар из каталога»?
 * Скрываем только при явном «Да» (или «yes»). Пусто, «Нет» и любые другие
 * значения — товар показывается.
 * @param {*} value содержимое ячейки
 * @return {boolean}
 */
function isExclusionValue_(value) {
  var text = toText_(value).replace(/\s+/g, ' ').trim().toLowerCase();
  return text === 'да' || text === 'yes';
}

/** Строка скрыта столбцом «Исключение»? @return {boolean} */
function isExcluded_(row) {
  return isExclusionValue_(row.exclusion);
}

/**
 * Ссылка на фото нужного размера. Google отдаёт картинку любого масштаба
 * по одной и той же ссылке — меняем только параметр «=s2048».
 * У ссылок с Диска параметра размера нет — дописываем его в конец.
 * @param {string} url прямая ссылка на картинку
 * @param {string} size размер, например 'w600-rj' (лёгкий JPEG)
 * @return {string}
 */
function resizeImageUrl_(url, size) {
  if (!url) return '';
  var text = String(url);
  if (/=[swh]\d+/.test(text)) return text.replace(/=[swh]\d+/, '=' + size);
  if (text.indexOf('googleusercontent.com/d/') !== -1) return text + '=' + size;
  return text;
}

/**
 * Карта фото из скрипта прайса: «артикул → 'fileId|версия'».
 * Кэшируется на PHOTO_FEED_TTL секунд; force=true забирает заново.
 * Любая ошибка сети или формата — пустая карта (тогда работает Photos.gs).
 * @param {boolean} force не смотреть в кэш
 * @return {Object<string, string>}
 */
function getPhotoMap_(force) {
  var cache = CacheService.getScriptCache();
  var cacheKey = 'photoFeed:v1:' + PHOTO_FEED_URL;

  if (!force) {
    var cached = cache.get(cacheKey);
    if (cached) {
      try { return JSON.parse(cached); } catch (error) { /* кэш битый — заберём заново */ }
    }
  }

  var map = {};
  try {
    var url = PHOTO_FEED_URL + '?photos=' + encodeURIComponent(PHOTO_FEED_TOKEN);
    var response = UrlFetchApp.fetch(url, { muteHttpExceptions: true, contentType: 'application/json' });
    if (response.getResponseCode() === 200) {
      var data = JSON.parse(response.getContentText() || '{}');
      if (data && data.map && typeof data.map === 'object') {
        map = data.map;
      }
    }
  } catch (error) {
    map = {};   // витрина прайса недоступна — остаёмся на карте Photos.gs
  }

  var json = JSON.stringify(map);
  if (json.length < 90000) cache.put(cacheKey, json, PHOTO_FEED_TTL);
  return map;
}

/**
 * Фото товара с Google Диска по артикулу.
 * Основной источник — карта из скрипта прайса (новые и заменённые фото
 * появляются на витрине после кнопки «Фото: синхронизировать по папке»),
 * запасной — карта DRIVE_PHOTOS из Photos.gs.
 * Формат записи: "id файла|версия". Версия попадает в адрес как ?v=...
 * и нужна, чтобы после замены фото браузер не показывал старую копию из кэша.
 * @param {string} code артикул
 * @return {string} ссылка без размера или пустая строка
 */
function drivePhotoUrl_(code) {
  if (!code) return '';
  return drivePhotoUrlFromMap_(getPhotoMap_(false), code);
}

/**
 * То же, но карта уже получена (чтобы не запрашивать её на каждый товар).
 * @param {Object<string, string>} map карта «артикул → id|версия»
 * @param {string} code артикул
 * @return {string}
 */
function drivePhotoUrlFromMap_(map, code) {
  if (!code) return '';
  var key = String(code).trim();
  var raw = (map && map[key]) ? String(map[key]) : '';
  if (!raw && typeof DRIVE_PHOTOS !== 'undefined') raw = String(DRIVE_PHOTOS[key] || '');
  if (!raw) return '';

  var parts = raw.split('|');
  var base = (typeof DRIVE_PHOTO_BASE === 'undefined') ? 'https://lh3.googleusercontent.com/d/' : DRIVE_PHOTO_BASE;
  // =s2048 — заготовка размера: клиент заменяет её на нужный (=w400-rj и т.п.)
  var url = base + parts[0] + '=s2048';
  if (parts[1]) url += '?v=' + parts[1];
  return url;
}

/**
 * Артикул из ключа картинки: 'vl:9306@12' -> '9306'.
 * @param {string} key ключ картинки
 * @return {string}
 */
function codeFromImageKey_(key) {
  var text = String(key || '');
  var at = text.indexOf('@');
  if (at !== -1) text = text.slice(0, at);
  var colon = text.indexOf(':');
  if (colon !== -1) text = text.slice(colon + 1);
  return text;
}

/**
 * Скачивает картинки для списка ключей и возвращает их как data:image/...;base64.
 * Порядок попыток: фото с Диска -> ссылка из таблицы -> (если и она не отдалась,
 * картинка попадёт в повторную попытку на клиенте).
 * @return {Object<string, string>}
 */
function fetchImages_(keys, index) {
  var result = {};

  // Для каждой картинки — список источников: сначала Диск, потом таблица
  var plan = [];
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var candidates = [];
    var driveUrl = drivePhotoUrl_(codeFromImageKey_(key));
    if (driveUrl) candidates.push(driveUrl);
    if (index[key]) candidates.push(index[key]);
    if (candidates.length) plan.push({ key: key, candidates: candidates });
  }

  // Первый проход — основной источник, второй — запасной
  fetchStep_(plan, 0, result);
  fetchStep_(plan, 1, result);
  return result;
}

/**
 * Один проход по источникам: скачивает n-й источник каждой картинки, которой
 * ещё нет в result.
 * @param {Array<Object>} plan что качать
 * @param {number} step номер источника
 * @param {Object<string, string>} result сюда складываем готовые картинки
 */
function fetchStep_(plan, step, result) {
  var urls = [];
  var keyByUrl = {};

  for (var i = 0; i < plan.length; i++) {
    if (result[plan[i].key]) continue;
    var list = plan[i].candidates;
    if (step >= list.length) continue;

    var url = resizeImageUrl_(list[step], IMAGE_FALLBACK_SIZE);
    if (keyByUrl[url]) continue;
    keyByUrl[url] = plan[i].key;
    urls.push(url);
  }
  if (!urls.length) return;

  var map = embedImages_(urls);
  for (var j = 0; j < urls.length; j++) {
    if (map[urls[j]]) result[keyByUrl[urls[j]]] = map[urls[j]];
  }
}

/**
 * Скачивает картинки пакетом (UrlFetchApp.fetchAll — параллельно) и превращает их
 * в data:image/...;base64.
 * @return {Object<string, string>}
 */
function embedImages_(urls) {
  var map = {};
  if (!urls.length) return map;

  var requests = urls.map(function (url) {
    return { url: url, muteHttpExceptions: true };
  });

  var responses;
  try {
    responses = UrlFetchApp.fetchAll(requests);
  } catch (err) {
    return map;
  }

  var budget = IMAGE_BUDGET_CHARS;
  for (var i = 0; i < urls.length; i++) {
    var response = responses[i];
    if (!response || response.getResponseCode() !== 200) continue;

    var blob = response.getBlob();
    // У Blob содержимое берётся методом getBytes() (Byte[]).
    var bytes = (typeof blob.getBytes === 'function') ? blob.getBytes() : response.getContent();
    if (!bytes || !bytes.length) continue;
    if (bytes.length > MAX_IMAGE_BYTES) continue;

    var dataUrl = 'data:' + (blob.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(bytes);
    if (dataUrl.length > budget) continue;
    budget -= dataUrl.length;

    map[urls[i]] = dataUrl;
  }
  return map;
}

/** Убирает пустые и повторяющиеся ссылки. @return {Array<string>} */
function uniqueUrls_(urls) {
  var result = [];
  for (var i = 0; i < urls.length; i++) {
    if (urls[i] && result.indexOf(urls[i]) === -1) result.push(urls[i]);
  }
  return result;
}

/** Проверяет, что значение ячейки — картинка внутри ячейки (CellImage). @return {boolean} */
function isCellImage_(value) {
  return !!value && typeof value === 'object' && typeof value.getContentUrl === 'function';
}

/** Достаёт ссылку на картинку из объекта CellImage. @return {string} */
function getCellImageUrl_(cellImage) {
  try {
    var url = cellImage.getContentUrl();
    return url ? String(url) : '';
  } catch (err) {
    return '';
  }
}


/* ==========================================================================
 *  КАТЕГОРИИ И РАЗНОЕ
 * ========================================================================== */

/**
 * Категория по названию листа: отдельный лист и есть категория.
 * Единственный источник категории в каталоге: столбцы таблицы её больше не задают.
 * @param {string} sheetName название листа
 * @return {string} 'Сапборды' | 'Каяки' | 'Аксессуары' | ''
 */
function categoryFromSheetName_(sheetName) {
  var text = toText_(sheetName).toLowerCase();
  if (!text) return '';
  if (/аксессуар/.test(text)) return 'Аксессуары';
  if (/катамаран/.test(text)) return 'Катамараны';
  if (/каяк|байдарк|лодк/.test(text)) return 'Каяки';
  if (/отопител|обогреват|подогреват|печ/.test(text)) return 'Отопители';
  if (/сапборд|сап\b|sup/.test(text)) return 'Сапборды';
  return '';
}

/**
 * Определяет категорию товара. Запасной вариант: работает только если лист
 * не дал категорию. Признаки берём из названия, цены и длины.
 *
 * @param {string} name название (столбец B)
 * @param {number} price цена (столбец F)
 * @param {number} length длина в см (столбец G)
 * @return {string} 'Сапборды', 'Каяки' или 'Аксессуары'
 */
function detectCategory_(name, price, length) {
  var lowerName = String(name || '').toLowerCase();
  var i;

  // 1. Каяки и гребные лодки
  if (/каяк|kayak|лодка/.test(lowerName)) return 'Каяки';

  // 2. Аксессуарное слово в названии (весло, жилет, насос, сумка, чехол…)
  for (i = 0; i < ACCESSORY_WORDS.length; i++) {
    if (lowerName.indexOf(ACCESSORY_WORDS[i]) !== -1) return 'Аксессуары';
  }

  // 3. Доска: длина от 250 см либо слово-признак в названии
  if (length >= 250) return 'Сапборды';
  if (/сап|sup|доск|борд/.test(lowerName)) return 'Сапборды';

  // 4. Дешёвые позиции прайса — аксессуары, остальное тоже аксессуары
  if (price > 0 && price < ACCESSORY_PRICE_LIMIT) return 'Аксессуары';
  return 'Аксессуары';
}

/** Превращает значение ячейки в аккуратную строку. @return {string} */
function toText_(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\u00A0/g, ' ').trim();
}

/**
 * Превращает значение ячейки в число: понимает 11676, «11 676,00 ₽», «5 шт» и т. п.
 * @return {number}
 */
function toNumber_(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return isFinite(value) ? value : 0;

  var cleaned = String(value)
    .replace(/\u00A0/g, '')
    .replace(/\s+/g, '')
    .replace(/,/g, '.')
    .replace(/[^0-9.\-]/g, '');

  var number = parseFloat(cleaned);
  return isNaN(number) ? 0 : number;
}
