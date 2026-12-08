import {
  CARTON_SIZES,
  CARTON_TYPES,
  QUICK_COLORS,
  buildMultiCartonDistribution,
  mergeDuplicateSkuNewProducts,
} from './carton-presets.mjs';
import { resolveSupportWhatsappConfig } from './support-config.mjs';

function getSupportWhatsapp() {
  return state.data?.supportWhatsapp ?? state.bootstrap?.supportWhatsapp ?? resolveSupportWhatsappConfig();
}

function normalizeLocalizedNumberInput(raw) {
  return String(raw ?? '')
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06F0))
    .replace(/[٫،,]/g, '.')
    .trim();
}

function readRequestedPageFromLocation() {
  try {
    const url = new URL(window.location.href);
    const paramPage = url.searchParams.get('page')?.trim().toLowerCase() || '';
    const hashPage = url.hash.replace(/^#\/?/, '').trim().toLowerCase();
    const pathPage = url.pathname.replace(/^\/+|\/+$/g, '').trim().toLowerCase();
    const candidate = paramPage || hashPage || pathPage;
    if (!candidate) return null;
    if (candidate === 'profit-loss') return 'reports';
    return candidate;
  } catch {
    return null;
  }
}

function isPageAuthorized(page) {
  if (page === 'license') return true;
  const caps = state.data?.capabilities;
  if (!caps) return false;
  if (caps.cashierMode) return ['pos', 'inventory', 'sales', 'license'].includes(page);
  if (['reports', 'financial-map', 'accounting'].includes(page)) return Boolean(caps.canViewAccounting);
  if (page === 'expenses') return Boolean(caps.canViewExpenses);
  if (page === 'monthly-expenses') return Boolean(caps.canViewMonthlyExpenses);
  if (page === 'top-products') return Boolean(caps.canViewSales);
  if (page === 'stocktake') return Boolean(caps.canAdjustInventory);
  if (page === 'backups') return Boolean(caps.canManageBackups);
  if (page === 'users') return Boolean(caps.canManageUsers);
  if (page === 'audit-logs') return Boolean(caps.canViewAuditLogs);
  if (page === 'shifts') return !caps.cashierMode;
  return ['dashboard', 'pos', 'inventory', 'sales', 'suppliers'].includes(page);
}

const PENDING_CHECKOUT_STORAGE_KEY = 'retailos_pending_checkout';

function loadPendingCheckoutFromStorage() {
  let raw;
  try {
    raw = localStorage.getItem(PENDING_CHECKOUT_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const valid = Boolean(
      parsed
      && typeof parsed === 'object'
      && typeof parsed.idempotencyKey === 'string'
      && typeof parsed.tenantId === 'string'
      && typeof parsed.storeId === 'string'
      && typeof parsed.userId === 'string'
      && parsed.payload
      && Array.isArray(parsed.cart),
    );
    if (!valid) {
      try {
        localStorage.removeItem(PENDING_CHECKOUT_STORAGE_KEY);
      } catch { /* ignore */ }
      toast('تم مسح فاتورة معلّقة غير صالحة. ابدأ فاتورة جديدة.', 'error');
      return null;
    }
    return parsed;
  } catch {
    try {
      localStorage.removeItem(PENDING_CHECKOUT_STORAGE_KEY);
    } catch { /* ignore */ }
    toast('تم مسح فاتورة معلّقة تالفة. ابدأ فاتورة جديدة.', 'error');
    return null;
  }
}

function savePendingCheckoutToStorage(record) {
  try {
    localStorage.setItem(PENDING_CHECKOUT_STORAGE_KEY, JSON.stringify(record));
    state.pendingCheckout = record;
    return true;
  } catch {
    return false;
  }
}

function clearPendingCheckoutStorage() {
  try {
    localStorage.removeItem(PENDING_CHECKOUT_STORAGE_KEY);
    state.pendingCheckout = null;
    state.cartIdempotencyKey = null;
    return true;
  } catch {
    return false;
  }
}

function restorePendingCheckoutForStore() {
  state.pendingCheckout = null;
  const pending = loadPendingCheckoutFromStorage();
  if (!pending) return;
  const activeTenantId = state.data?.tenantId;
  const activeStoreId = state.data?.selectedStoreId;
  const activeUserId = state.user?.id ?? state.data?.user?.id;
  if (!activeTenantId || !activeStoreId || !activeUserId) return;
  if (pending.tenantId !== activeTenantId || pending.storeId !== activeStoreId || pending.userId !== activeUserId) {
    return;
  }
  const normalized = pending.status === 'submitting'
    ? { ...pending, status: 'ambiguous', lastError: pending.lastError || 'تمت إعادة تحميل الصفحة أثناء إرسال الفاتورة — راجع الفواتير أو أعد المحاولة بأمان' }
    : pending;
  if (!savePendingCheckoutToStorage(normalized)) {
    state.pendingCheckout = normalized;
  }
  state.cart = normalized.cart.map((item) => ({ ...item }));
  state.cartDiscountRaw = String(normalized.cartDiscountRaw ?? '');
  state.paymentMethod = normalized.paymentMethod || 'CASH';
  state.splitCashRaw = String(normalized.splitCashRaw ?? '');
  state.splitElectronicRaw = String(normalized.splitElectronicRaw ?? '');
  state.splitElectronicMethod = normalized.splitElectronicMethod === 'MOBILE' ? 'MOBILE' : 'CARD';
  state.splitLastEdited = normalized.splitLastEdited === 'electronic' ? 'electronic' : 'cash';
  state.cartIdempotencyKey = normalized.idempotencyKey;
  if (isPageAuthorized('pos')) {
    state.page = 'pos';
  }
}

const state = {
  bootstrap: null,
  license: null,
  licenseBypassForBackups: false,
  licenseBypassForLogin: false,
  licenseRetryTimer: null,
  licenseRetryInFlight: false,
  postSetupDailyBackupKey: null,
  user: null,
  data: null,
  page: 'dashboard',
  requestedPage: readRequestedPageFromLocation(),
  accessDeniedNotice: '',
  query: '',
  cart: [],
  pendingOrderAgainProductId: null,
  showArchivedSuppliers: false,
  cartDiscountRaw: '',
  cartIdempotencyKey: null,
  posInputError: '',
  posDirtyInvalid: false,
  paymentMethod: 'CASH',
  splitCashRaw: '',
  splitElectronicRaw: '',
  splitElectronicMethod: 'CARD',
  splitLastEdited: 'cash',
  pendingCheckout: null,
  isSaving: false,
  report: null,
  reportKey: null,
  reportOffset: 0,
  reportFrom: null,
  reportTo: null,
  productStats: null,
  analyticsFrom: null,
  analyticsTo: null,
  supplierStats: null,
  analyticsKey: null,
  salesHistory: null,
  salesHistoryTotal: 0,
  salesHistorySearch: '',
  salesFrom: null,
  salesTo: null,
  salesPreset: 'today',
  salesSummary: null,
  salesSummaryKey: null,
  shiftsData: null,
  shiftPreset: 'today',
  shiftFrom: null,
  shiftTo: null,
  supplierDatePreset: 'today',
  supplierFrom: null,
  supplierTo: null,
  auditLogs: null, auditChainVerification: null, auditLogsKey: null, plSection: 'overview', analyticsSection: 'all', dailyBackups: null, dailyBackupsKey: null,
  expenseSection: 'monthly',
  financialMap: null,
  financialMapKey: null,
  financialMapRange: 'today',
  financialMapCustomRange: null,
  growthForecast: null,
  growthForecastKey: null,
  stocktakeList: null,
  stocktakeListStoreId: null,
  stocktakeListError: null,
  stocktakeActive: null,
  stocktakeTab: 'ALL',
  stocktakeQuery: '',
  stocktakeCategory: '',
  stocktakeScanStep: 1,
  stocktakeNoScanner: localStorage.getItem('retailos_stocktake_no_scanner') !== '0',
  stocktakeViewMode: localStorage.getItem('retailos_stocktake_view_mode') === 'cards' ? 'cards' : 'table',
  stocktakeSmartQuery: '',
  stocktakeSmartHighlight: 0,
  stocktakeSmartOpen: false,
  stocktakeLastScans: [],
  stocktakeDirtyMap: {},
  stocktakeSaving: false,
  stocktakeLastSavedAt: null,
  stocktakeCreating: false,
};

function businessTimeZone() {
  return state.data?.company?.timezone || 'Africa/Cairo';
}

function localDateIso(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: businessTimeZone(),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (y && m && day) return `${y}-${m}-${day}`;
  } catch { /* fall back to local date parts below */ }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function shiftIsoDays(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

function ensureSalesDefaultFilter() {
  if (state.salesFrom === null || state.salesFrom === undefined || state.salesTo === null || state.salesTo === undefined) {
    const today = localDateIso();
    state.salesPreset = 'today';
    state.salesFrom = today;
    state.salesTo = today;
  }
}

function ensureShiftDefaultFilter() {
  if (state.shiftFrom === null || state.shiftFrom === undefined || state.shiftTo === null || state.shiftTo === undefined) {
    const today = localDateIso();
    state.shiftPreset = 'today';
    state.shiftFrom = today;
    state.shiftTo = today;
  }
}

function getModalRoot() {
  let root = document.querySelector('#modal-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'modal-root';
    document.body.append(root);
  }
  return root;
}

const icons = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  bag: '<path d="M5 8h14l1 13H4L5 8Z"/><path d="M9 8a3 3 0 0 1 6 0"/>',
  box: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 8 9 5 9-5"/><path d="M3 8v9l9 5 9-5V8M12 13v9"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  store: '<path d="M3 10v10h18V10M2 10l2-7h16l2 7"/><path d="M2 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0M9 20v-6h6v6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M19 12H5m7 7-7-7 7-7"/>',
  'arrow-back': '<path d="M5 12h14m-7-7 7 7-7 7"/>',
  logout: '<path d="M10 17l5-5-5-5M15 12H3"/><path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7"/>',
  scan: '<path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M4 12h16"/>',
  wallet: '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 8h18M16 14h2"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 8v6M23 11h-6"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9a2.5 2.5 0 1 1 4.5 1.5c-.8 1-2.1 1.2-2.1 2.8M12 17h.01"/>',
  moon: '<path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5 8.5 8.5 0 1 0 20.5 14.2Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  filter: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  play: '<polygon points="5 3 19 12 5 21 5 3"/>',
  message: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>',
};

function getTheme() {
  try { return localStorage.getItem('retailos-theme') === 'dark' ? 'dark' : 'light'; }
  catch { return 'light'; }
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('retailos-theme', theme); } catch { /* Theme still applies until this page closes. */ }
}

setTheme(getTheme());

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة المحدد'));
    reader.readAsDataURL(file);
  });
}

async function compressProductImageFile(file) {
  const mime = String(file?.type || '').toLowerCase();
  const hasImageExt = /\.(png|jpe?g|jfif|webp|gif|bmp|avif)$/i.test(String(file?.name || ''));
  if (!file || (!mime.startsWith('image/') && !hasImageExt)) {
    throw new Error('صيغة الصورة غير مدعومة. اختر صورة بصيغة JPG أو PNG.');
  }
  if (file.size> 10 * 1024 * 1024) {
    throw new Error('حجم الصورة كبير جدًا. اختر صورة أصغر من 10 ميجابايت.');
  }
  const sourceUrl = await readFileAsDataUrl(file);
  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('تعذر قراءة ملف الصورة المحدد'));
    image.src = sourceUrl;
  });

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('تعذر تجهيز الصورة. جرّب صورة أخرى.');

  const maxLimit = 220_000;
  let dataUrl = '';
  for (const maxDim of [640, 480, 320, 256, 192]) {
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    canvas.width = width;
    canvas.height = height;
    ctx.fillStyle = window.getComputedStyle(document.documentElement).getPropertyValue('--print-bg').trim() || 'white';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    for (const [format, quality] of [['image/webp', 0.82], ['image/jpeg', 0.82], ['image/jpeg', 0.65], ['image/jpeg', 0.45]]) {
      const candidate = canvas.toDataURL(format, quality);
      if (!candidate.startsWith(`data:${format}`)) continue;
      dataUrl = candidate;
      if (candidate.length <= maxLimit) return candidate;
    }
  }
  if (!dataUrl || dataUrl.length> 240_000) {
    throw new Error('حجم الصورة بعد الضغط لا يزال كبيرًا، جرب صورة أصغر');
  }
  return dataUrl;
}

function renderProductThumb(product, fallbackHtml = '', className = 'product-avatar-img') {
  if (!product?.imagePath) return fallbackHtml;
  return `<img src="${escapeHtml(product.imagePath)}" alt="${escapeHtml(product.name || '')}" class="${className}" loading="lazy">`;
}

function renderProductImagePicker(imagePath = '') {
  const safePath = String(imagePath || '').trim();
  return `<div class="product-image-picker" data-image-picker>
    <input type="hidden" name="imagePath" value="${escapeHtml(safePath)}">
    <div class="product-image-preview ${safePath ? 'has-image' : ''}" data-image-preview>
      ${safePath ? `<img src="${escapeHtml(safePath)}" alt="صورة المنتج">` : `${icon('box', 24)}`}
    </div>
    <div class="product-image-controls">
      <div class="product-image-title">صورة المنتج (اختياري)</div>
      <small class="product-image-hint">تظهر في نقطة البيع لمساعدة الكاشير في التعرف على المنتج بسرعة.</small>
      <div class="product-image-actions">
        <input type="file" accept="image/*"  data-image-file hidden>
        <button type="button" class="button button-secondary button-sm" data-pick-image-btn>${safePath ? 'تغيير الصورة' : 'رفع صورة للمنتج'}</button>
        <button type="button" class="button button-secondary button-sm" data-camera-image-btn>تصوير بالكاميرا</button>
        <button type="button" class="button button-secondary button-sm product-image-remove-btn" data-remove-image-btn ${safePath ? '' : 'hidden'}>حذف الصورة</button>
      </div>
    </div>
  </div>`;
}

function bindProductImagePicker(container) {
  const picker = container?.querySelector('[data-image-picker]');
  if (!picker) return;
  const hiddenInput = picker.querySelector('input[name="imagePath"]');
  const fileInput = picker.querySelector('[data-image-file]');
  const pickBtn = picker.querySelector('[data-pick-image-btn]');
  const cameraBtn = picker.querySelector('[data-camera-image-btn]');
  const removeBtn = picker.querySelector('[data-remove-image-btn]');
  const preview = picker.querySelector('[data-image-preview]');

  const syncUi = (value) => {
    const clean = String(value || '').trim();
    hiddenInput.value = clean;
    preview.classList.toggle('has-image', Boolean(clean));
    preview.innerHTML = clean
      ? `<img src="${escapeHtml(clean)}" alt="معاينة صورة المنتج">`
      : `${icon('box', 24)}`;
    pickBtn.textContent = clean ? 'تغيير الصورة' : 'رفع صورة للمنتج';
    removeBtn.hidden = !clean;
  };

  pickBtn?.addEventListener('click', () => fileInput?.click());
  cameraBtn?.addEventListener('click', async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('الكاميرا غير متاحة. تأكد من توصيلها ومنح الإذن للبرنامج.', 'error');
      return;
    }

    const overlay = document.createElement('div');
    overlay.className = 'camera-capture-overlay';
    overlay.innerHTML = `<section class="camera-capture-dialog" role="dialog" aria-modal="true" aria-labelledby="camera-capture-title">
      <div class="modal-heading"><h2 id="camera-capture-title">تصوير صورة المنتج</h2></div>
      <video class="camera-capture-video" autoplay muted playsinline aria-label="معاينة الكاميرا"></video>
      <p class="camera-capture-message" role="status">اسمح باستخدام الكاميرا لالتقاط الصورة.</p>
      <div class="modal-actions">
        <button type="button" class="button button-secondary" data-camera-cancel>إلغاء</button>
        <button type="button" class="button button-primary" data-camera-capture disabled>التقاط واستخدام الصورة</button>
      </div>
    </section>`;
    document.body.append(overlay);

    const video = overlay.querySelector('video');
    const captureBtn = overlay.querySelector('[data-camera-capture]');
    const cancelBtn = overlay.querySelector('[data-camera-cancel]');
    const message = overlay.querySelector('.camera-capture-message');
    let stream = null;
    let closed = false;
    const stopCamera = () => {
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      if (video) video.srcObject = null;
    };
    const closeCamera = () => {
      if (closed) return;
      closed = true;
      stopCamera();
      overlay.remove();
      document.removeEventListener('keydown', onEscape);
      window.removeEventListener('pagehide', closeCamera);
      cameraBtn.focus();
    };
    const onEscape = (event) => {
      if (event.key === 'Escape') closeCamera();
    };
    cancelBtn.addEventListener('click', closeCamera);
    document.addEventListener('keydown', onEscape);
    window.addEventListener('pagehide', closeCamera, { once: true });
    captureBtn.addEventListener('click', async () => {
      if (closed || !stream || !video.videoWidth || !video.videoHeight) return;
      captureBtn.disabled = true;
      message.textContent = 'جاري تجهيز الصورة...';
      try {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('تعذر تجهيز الصورة. جرّب صورة أخرى.');
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve, reject) => canvas.toBlob(
          (result) => result ? resolve(result) : reject(new Error('تعذر التقاط الصورة')),
          'image/jpeg',
          0.9,
        ));
        stopCamera();
        const photo = new File([blob], 'retailos-camera.jpg', { type: blob.type || 'image/jpeg' });
        const dataUrl = await compressProductImageFile(photo);
        syncUi(dataUrl);
        closeCamera();
        toast('تم تصوير صورة المنتج وتجهيزها');
      } catch (error) {
        toast(error.message || 'تعذر التقاط صورة المنتج', 'error');
        closeCamera();
      }
    });

    cameraBtn.disabled = true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (closed) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play();
      captureBtn.disabled = false;
      message.textContent = 'وجّه الكاميرا إلى المنتج ثم التقط الصورة.';
    } catch (error) {
      const denied = error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError';
      message.textContent = denied
        ? 'لم يتم السماح بالكاميرا. يمكنك السماح بها من إعدادات النظام أو رفع صورة من الجهاز.'
        : 'تعذر تشغيل الكاميرا أو لم يتم العثور على كاميرا. يمكنك رفع صورة من الجهاز.';
      captureBtn.hidden = true;
      toast(message.textContent, 'error');
    } finally {
      cameraBtn.disabled = false;
    }
  });
  removeBtn?.addEventListener('click', () => {
    if (fileInput) fileInput.value = '';
    syncUi('');
    toast('تمت إزالة صورة المنتج');
  });
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    pickBtn.disabled = true;
    pickBtn.textContent = 'جاري تجهيز الصورة...';
    try {
      const dataUrl = await compressProductImageFile(file);
      syncUi(dataUrl);
      toast('تم تجهيز صورة المنتج بنجاح');
    } catch (error) {
      toast(error.message || 'تعذر تحميل الصورة', 'error');
      syncUi(hiddenInput.value);
    } finally {
      pickBtn.disabled = false;
    }
  });
}
function closeAccountMenu() {
  const menu = document.querySelector('#account-menu');
  const toggle = document.querySelector('#account-menu-toggle');
  if (menu && toggle) {
    menu.hidden = true;
    document.querySelector('.sidebar')?.classList.remove('account-menu-open');
    toggle.setAttribute('aria-expanded', 'false');
  }
}

document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;
  if (!event.target.closest('.account-control')) closeAccountMenu();
  const closeBtn = event.target.closest('[data-close-modal], [data-close-employee], [data-close-password], [data-close-breakdown], [data-close-return], [data-close-notifications], [data-close-barcode-modal], [data-close-inventory-details], [data-close-category]');
  if (closeBtn) {
    if (closeBtn.matches('.modal-backdrop') && event.target !== closeBtn) return;
    const overlayContainer = closeBtn.closest('#category-modal-root, #modal-root');
    if (overlayContainer) overlayContainer.innerHTML = '';
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    const lightbox = document.querySelector('.pos-image-lightbox');
    if (lightbox) { lightbox.remove(); return; }
    const menu = document.querySelector('#account-menu');
    const toggle = document.querySelector('#account-menu-toggle');
    if (menu && toggle && !menu.hidden) { closeAccountMenu(); toggle.focus(); }
  }
});
window.addEventListener('resize', closeAccountMenu);

const navItems = [
  { id: 'dashboard', label: 'الرئيسية', icon: 'grid' },
  { id: 'pos', label: 'نقطة البيع', icon: 'bag' },
  { id: 'sales', label: 'المبيعات', icon: 'chart' },
  { id: 'suppliers', label: 'التجار والمشتريات', icon: 'users' },
  { id: 'inventory', label: 'المخزون', icon: 'store' },
  { id: 'shifts', label: 'الشيفتات', icon: 'clock' },
  { id: 'expenses', label: 'المصروفات', icon: 'wallet' },
  { id: 'reports', label: 'الأرباح والخسائر', icon: 'chart' },
  { id: 'financial-map', label: 'المسار المالي', icon: 'chart' },
  { id: 'top-products', label: 'التقارير والإحصائيات', icon: 'chart' },
  { id: 'stocktake', label: 'الجرد الشامل', icon: 'scan' },
];
const extraPageTitles = { backups: 'النسخ الاحتياطي اليومي والاستعادة', 'audit-logs': 'سجل المراجعة والأمان', 'monthly-expenses': 'الالتزامات الشهرية', 'financial-map': 'المسار المالي وحركة النقدية', shifts: 'سجل الشيفتات ومتابعة الحضور', users: 'المستخدمون وسجل الحضور', license: 'الاشتراك والترخيص' };

function icon(name, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] ?? ''}</svg>`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

async function api(path, options = {}) {
  const method = String(options.method ?? 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && path !== '/api/login' && !options.skipConfirm) {
    const operation = mutationLabel(path, method);
    await requireMutationConfirmation(operation);
  }
  let response;
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
    });
  } catch (networkError) {
    if (networkError instanceof TypeError) {
      throw Object.assign(new Error('تعذر الاتصال بالبرنامج. أعد فتحه وحاول مرة أخرى.'), { cause: networkError, isNetworkError: true });
    }
    throw Object.assign(networkError, { isNetworkError: true });
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && state.user) {
      state.user = null;
      state.data = null;
      render();
    }
    if (response.status === 402 && result?.code === 'LICENSE_REQUIRED') {
      state.license = {
        ...(state.license ?? {}),
        status: result.licenseStatus || 'UNLICENSED',
        reason: result.error || 'يلزم تفعيل الاشتراك',
      };
      state.licenseBypassForBackups = false;
      state.licenseBypassForLogin = false;
      render();
    }
    if (response.status === 503 && result?.code === 'HARDWARE_IDENTITY_UNAVAILABLE') {
      state.license = {
        status: 'HARDWARE_UNAVAILABLE',
        retryable: true,
        machineId: '',
        reason: result.error || 'تعذر التحقق المؤقت من معرف الجهاز أثناء بدء تشغيل نظام التشغيل — يرجى إعادة المحاولة خلال لحظات',
      };
      state.licenseBypassForBackups = false;
      state.licenseBypassForLogin = false;
      render();
    }
    throw Object.assign(new Error(result.error || 'تعذر إتمام العملية. حاول مرة أخرى.'), { status: response.status, payload: result });
  }
  return result;
}

function getConfirmModalRoot() {
  let root = document.querySelector('#confirm-modal-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'confirm-modal-root';
    document.body.append(root);
  }
  return root;
}

function showConfirmModal({ title = 'تأكيد العملية', message = '', confirmText = 'تأكيد ومتابعة', cancelText = 'إلغاء', danger = false } = {}) {
  return new Promise((resolve) => {
    const root = getConfirmModalRoot();
    root.innerHTML = `
      <div class="confirm-backdrop" role="presentation">
        <section class="confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="confirm-modal-title" aria-describedby="confirm-modal-msg">
          <div class="confirm-icon-wrap ${danger ? 'confirm-danger' : ''}">${icon(danger ? 'alert' : 'check', 24)}</div>
          <h3 id="confirm-modal-title" class="confirm-title">${escapeHtml(title)}</h3>
          <p id="confirm-modal-msg" class="confirm-message">${escapeHtml(message)}</p>
          <div class="confirm-actions">
            <button type="button" class="button button-secondary" data-confirm-cancel>${escapeHtml(cancelText)}</button>
            <button type="button" class="button ${danger ? 'button-danger' : 'button-primary'}" data-confirm-accept>${escapeHtml(confirmText)}</button>
          </div>
        </section>
      </div>
    `;
    let settled = false;
    const cleanup = (accepted) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown);
      root.innerHTML = '';
      resolve(accepted);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') cleanup(false);
    };
    document.addEventListener('keydown', onKeyDown);
    root.querySelector('[data-confirm-cancel]')?.addEventListener('click', () => cleanup(false));
    root.querySelector('[data-confirm-accept]')?.addEventListener('click', (event) => {
      event.currentTarget.disabled = true;
      cleanup(true);
    });
    root.querySelector('[data-confirm-accept]')?.focus();
  });
}

async function requireMutationConfirmation(operation) {
  const accepted = await showConfirmModal({
    title: 'تأكيد تنفيذ العملية',
    message: `هل تريد بالتأكيد ${operation}؟`,
    confirmText: 'تأكيد',
    cancelText: 'إلغاء',
  });
  if (!accepted) {
    const err = new Error('تم إلغاء العملية');
    err.isCancelled = true;
    throw err;
  }
}

function mutationLabel(path, method) {
  if (path === '/api/dev/reset-operational-data') return 'مسح بيانات التشغيل التجريبية بالكامل';
  if (path === '/api/license/activate') return 'تفعيل أو تجديد اشتراك رَفّ على هذا الجهاز';
  if (path === '/api/logout') return 'تسجيل الخروج من النظام';
  if (path === '/api/categories') return 'إضافة الفئة';
  if (/^\/api\/categories\/[^/?]+$/.test(path) && method === 'PATCH') return 'تعديل اسم الفئة';
  if (/^\/api\/suppliers\/[^/?]+\/archive$/.test(path)) return 'تغيير حالة أرشفة التاجر';
  if (/^\/api\/suppliers\/[^/?]+$/.test(path) && method === 'PATCH') return 'تعديل بيانات التاجر';
  if (/^\/api\/products\/?$/.test(path)) return 'إضافة المنتج';
  if (/^\/api\/products\/[^/?]+\/variants\/[^/?]+$/.test(path) && method === 'DELETE') return 'حذف تركيبة المنتج';
  if (/^\/api\/products\/[^/?]+$/.test(path)) return method === 'DELETE' ? 'حذف المنتج من قائمة البيع' : 'حفظ تعديلات المنتج';
  if (path === '/api/checkout') return 'تسجيل عملية البيع';
  if (path === '/api/shifts/start') return 'بدء الشيفت';
  if (path === '/api/shifts/end') return 'إنهاء الشيفت وتقفيل الدرج';
  if (path === '/api/accounting/opening-balances') return 'تسجيل رصيد الكاش الافتتاحي';
  if (path === '/api/accounting/treasury-transfer') return 'تحويل النقدية بين الدرج والخزينة والبنك';
  if (/^\/api\/purchases\/[^/?]+\/payments\/[^/?]+$/.test(path)) return method === 'DELETE' ? 'إلغاء وعكس دفعة السداد للتاجر' : 'تعديل دفعة السداد للتاجر وتحديث الحسابات';
  if (/^\/api\/purchases\/[^/?]+$/.test(path) && method === 'PATCH') return 'تعديل بيانات فاتورة الشراء';
  if (path.startsWith('/api/purchases')) return 'حفظ عملية المشتريات أو السداد';
  if (path.startsWith('/api/suppliers')) return 'حفظ بيانات التاجر';
  if (/^\/api\/sales\/[^/?]+\/exchange$/.test(path)) return 'تنفيذ استبدال الصنف وحساب فرق السعر';
  if (path.startsWith('/api/returns') || /^\/api\/sales\/[^/?]+\/returns$/.test(path)) return 'تسجيل المرتجع';
  if (/^\/api\/expenses\/[^/?]+$/.test(path) && method === 'DELETE') return 'حذف المصروف وعكس أثره المالي';
  if (/^\/api\/expenses\/[^/?]+$/.test(path) && method === 'PATCH') return 'تعديل المصروف وتحديث الحسابات';
  if (path.startsWith('/api/expenses') || path.startsWith('/api/recurring-expenses')) return 'تسجيل المصروف';
  if (path === '/api/users/shift-schedule') return 'حفظ مواعيد بدء الشيفت';
  if (path === '/api/attendance/check-in') return 'تسجيل الحضور اليومي';
  if (path.startsWith('/api/users')) return 'حفظ تغييرات الموظف';
  if (path === '/api/account/password') return 'تغيير كلمة المرور';
  if (path.startsWith('/api/stocktakes/') && path.endsWith('/commit')) return 'اعتماد وترحيل نتائج الجرد الشامل نهائيًا';
  if (path.startsWith('/api/stocktakes/') && path.endsWith('/cancel')) return 'إلغاء مسودة الجرد الشامل';
  if (path === '/api/stocktakes') return 'إنشاء جلسة جرد شامل جديدة';
  if (path.startsWith('/api/backups')) return 'تنفيذ عملية النسخ الاحتياطي';
  if (path === '/api/logout') return 'تسجيل الخروج';
  if (path === '/api/setup') return 'إنشاء حساب المدير';
  return 'تنفيذ العملية';
}

const westernIntFormatter = new Intl.NumberFormat('en-US-u-nu-latn', { useGrouping: true });

function money(value) {
  if (!value && value !== 0) return '—';
  if (typeof value === 'object' && value.amount && typeof value.amount === 'object') {
    value = value.amount;
  }
  const rawAmount = typeof value === 'object' ? value.amount : value;
  const minor = BigInt(String(rawAmount ?? '0').replace(/\..*$/, ''));
  const isNegative = minor < 0n;
  const absMinor = isNegative ? -minor : minor;
  const decimals = Number(value?.decimals ?? 2);
  const scale = 10n ** BigInt(decimals);
  const wholeFormatted = westernIntFormatter.format(absMinor / scale);
  const amount = decimals === 0
    ? wholeFormatted
    : `${wholeFormatted}.${(absMinor % scale).toString().padStart(decimals, '0')}`;
  const sign = isNegative ? '-' : '';
  return `${sign}${amount} ${value?.currency ?? 'EGP'}`.trim();
}

function normalizeAccountDisplayName(name, code = '') {
  const cleanCode = String(code ?? '').trim();
  const cleanName = String(name ?? '').trim();
  if (cleanCode === '1010' || /الدرج النقدي/.test(cleanName)) return 'الدرج النقدي';
  if (cleanCode === '1015' || /الخزينة/.test(cleanName)) return 'الخزينة';
  if (cleanCode === '1020' || /البنك|المحفظة/.test(cleanName)) return 'المحفظة';
  return cleanName.replace(/\s*[—-]?\s*\(?\b\d{4}\b\)?/g, '').trim() || cleanName;
}

function canPerformCashDrop() {
  const role = state.data?.user?.role;
  const isCashier = role === 'CASHIER' || Boolean(state.data?.capabilities?.cashierMode);
  return !isCashier && (role === 'OWNER' || role === 'STORE_MANAGER');
}

function renderTableSkeleton(rows = 6) {
  return `<div class="skeleton-table" role="status" aria-label="جاري التحميل">${Array.from({ length: rows }, () => '<div class="skeleton-row"><span class="skeleton-bar"></span><span class="skeleton-bar"></span><span class="skeleton-bar"></span><span class="skeleton-bar"></span></div>').join('')}</div>`;
}

function renderInlineErrorState(message, retryActionAttr) {
  return `<div class="state-block state-error" role="alert"><strong>${escapeHtml(message || 'تعذر تحميل البيانات.')}</strong><p>تحقق من استقرار البرنامج ثم أعد المحاولة.</p><button type="button" class="button button-secondary button-sm" ${retryActionAttr}>إعادة المحاولة</button></div>`;
}

function decimalPrice(value) {
  if (!value) return '0';
  const amount = BigInt(value.amount);
  const decimals = value.decimals;
  if (!decimals) return amount.toString();
  const digits = amount.toString().padStart(decimals + 1, '0');
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}

function formatDateTime(ts) {
  if (!ts) return '—';
  let str = String(ts).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const [y, m, d] = str.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric' }).format(date);
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(str)) {
    str = str.replace(' ', 'T') + 'Z';
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(str) && !str.endsWith('Z') && !/[+-]\d{2}/.test(str)) {
    str = str + 'Z';
  }
  const date = new Date(str);
  if (isNaN(date.getTime())) return String(ts);
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    timeZone: businessTimeZone(),
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hour12: true
  }).format(date);
}

function formatDateInTz(ts, options = { day: 'numeric', month: 'short', year: 'numeric' }) {
  const date = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: businessTimeZone(), ...options }).format(date);
}

function formatTimeInTz(ts, options = { hour: '2-digit', minute: '2-digit' }) {
  const date = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: businessTimeZone(), ...options }).format(date);
}

function formatDateTimeInTz(ts, options = { dateStyle: 'medium', timeStyle: 'short' }) {
  const date = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: businessTimeZone(), ...options }).format(date);
}

function toMinor(decimal, decimals) {
  const value = normalizeLocalizedNumberInput(decimal);
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error('اكتب السعر كرقم صحيح');
  const [whole = '0', fraction = ''] = value.split('.');
  if (fraction.length> decimals) throw new Error(`العملة تسمح بحد أقصى ${decimals} خانات عشرية`);
  return `${BigInt(whole) * (10n ** BigInt(decimals)) + BigInt(fraction.padEnd(decimals, '0') || '0')}`;
}

const FALLBACK_ATTR_LABELS = {
  color: 'اللون',
  colour: 'اللون',
  size: 'المقاس',
  style: 'الموديل',
  material: 'الخامة',
  type: 'النوع',
};

function formatVariantAttributes(product, attributes, fallback = 'النمط الأساسي') {
  if (!attributes) return fallback;
  const entries = Object.entries(attributes);
  if (!entries.length) return fallback;
  return entries.map(([key, value]) => {
    const optName = product?.options?.find((option) => option.key === key)?.name
      ?? FALLBACK_ATTR_LABELS[String(key).toLowerCase()]
      ?? key;
    return `${optName}: ${value}`;
  }).join(' · ');
}

function toast(message, kind = 'success') {
  const region = document.querySelector('#toast-region');
  if (!region) return;
  const resolvedKind = message === 'تم إلغاء العملية' ? 'neutral' : kind;
  const node = document.createElement('div');
  node.className = `toast toast-${resolvedKind}`;
  node.textContent = message;
  region.append(node);
  setTimeout(() => node.remove(), 3600);
}

async function loadData(storeId, year = state.selectedExpenseYear, month = state.selectedExpenseMonth) {
  const targetStore = storeId || state.data?.selectedStoreId;
  const params = new URLSearchParams();
  if (targetStore) params.set('storeId', targetStore);
  if (year) params.set('year', String(year));
  if (month) params.set('month', String(month));
  if (state.showArchivedSuppliers) params.set('includeArchivedSuppliers', '1');
  const query = params.toString() ? `?${params.toString()}` : '';
  state.data = await api(`/api/data${query}`);
  state.purchasesKey = null;
  state.purchasesHistory = null;
  state.purchasesSuppliers = null;
  state.purchasesSummary = null;
  state.returnsKey = null;
  state.returnsHistory = null;
  state.monthlyDirectExpensesKey = null;
  state.monthlyDirectExpenses = null;
  state.monthlyDirectExpensesError = null;
}

function applyRequestedRoute(fallbackDefault = 'dashboard') {
  const reqPage = state.requestedPage ?? readRequestedPageFromLocation();
  state.requestedPage = null;
  if (!reqPage) return;
  if (isPageAuthorized(reqPage)) {
    state.page = reqPage;
    state.accessDeniedNotice = '';
    return;
  }
  state.accessDeniedNotice = 'غير مصرح بالوصول إلى هذه الصفحة المالية — تم تحويلك إلى نقطة البيع';
  state.page = state.data?.capabilities?.cashierMode ? 'pos' : fallbackDefault;
  try {
    window.history.replaceState(null, '', '/');
  } catch { /* history updates are best-effort */ }
  toast(state.accessDeniedNotice, 'error');
}

function clearLicenseHardwareRetry() {
  if (state.licenseRetryTimer) {
    clearTimeout(state.licenseRetryTimer);
    state.licenseRetryTimer = null;
  }
}

const RETRYABLE_LICENSE_STATUSES = ['HARDWARE_UNAVAILABLE', 'LICENSE_CHECK_RETRYABLE'];

function isRetryableLicenseStatus(lic) {
  if (!lic || typeof lic !== 'object') return true;
  return lic.retryable === true || RETRYABLE_LICENSE_STATUSES.includes(lic.status);
}

function buildRetryableLicenseState(error, fallbackReason) {
  const hardware = error?.status === 503 && error?.payload?.code === 'HARDWARE_IDENTITY_UNAVAILABLE';
  return {
    status: hardware ? 'HARDWARE_UNAVAILABLE' : 'LICENSE_CHECK_RETRYABLE',
    retryable: true,
    machineId: state.license?.machineId || '',
    reason: (hardware && error?.message)
      || fallbackReason
      || 'تعذر التحقق من حالة الترخيص مؤقتًا — يعيد النظام المحاولة تلقائيًا مع إيقاف العمليات المالية لحماية البيانات.',
  };
}

// Never returns null: any failure yields a retryable, fail-closed (non-ACTIVE) license state.
async function fetchLicenseStatusSafe() {
  try {
    const lic = await api('/api/license/status');
    if (!lic || typeof lic !== 'object' || typeof lic.status !== 'string') {
      return buildRetryableLicenseState(null, 'جاري التحقق من الاشتراك، انتظر لحظة.');
    }
    if (!isRetryableLicenseStatus(lic)) clearLicenseHardwareRetry();
    return lic;
  } catch (error) {
    if (error?.status === 503 && error?.payload?.code === 'HARDWARE_IDENTITY_UNAVAILABLE') {
      return buildRetryableLicenseState(error);
    }
    return buildRetryableLicenseState(error, error?.isNetworkError
      ? 'تعذر التحقق من الاشتراك مؤقتًا. جاري إعادة المحاولة.'
      : undefined);
  }
}

function isUnauthenticatedError(error) {
  if (error?.status === 401) return true;
  const message = String(error?.message ?? '');
  return message.includes('تسجيل الدخول') || message.includes('انتهت الجلسة');
}

// Restores an existing server session (cookie) into state. Returns true when a session was hydrated.
async function hydrateAuthenticatedSession() {
  try {
    const session = await api('/api/data');
    state.user = session.user;
    state.data = session;
    state.page = session.capabilities?.cashierMode ? 'pos' : 'dashboard';
    applyRequestedRoute(state.page);
    restorePendingCheckoutForStore();
    return true;
  } catch (error) {
    if (isUnauthenticatedError(error)) {
      state.user = null;
      state.data = null;
      return false;
    }
    throw error;
  }
}

async function retryLicenseStatusNow() {
  if (state.licenseRetryInFlight) return;
  state.licenseRetryInFlight = true;
  clearLicenseHardwareRetry();
  try {
    if (!state.bootstrap) {
      try {
        state.bootstrap = await api('/api/bootstrap');
      } catch (error) {
        state.license = buildRetryableLicenseState(error, 'جاري إعادة الاتصال بالبرنامج، انتظر لحظة.');
        return;
      }
    }
    state.license = await fetchLicenseStatusSafe();
    if (state.license.status === 'ACTIVE' && state.bootstrap?.configured && !state.data) {
      try {
        await hydrateAuthenticatedSession();
      } catch (error) {
        state.license = buildRetryableLicenseState(error, 'تعذر تحميل البيانات مؤقتًا. جاري إعادة المحاولة.');
      }
    }
  } finally {
    state.licenseRetryInFlight = false;
    render();
  }
}

function scheduleLicenseHardwareRetry() {
  clearLicenseHardwareRetry();
  if (!isRetryableLicenseStatus(state.license)) return;
  state.licenseRetryTimer = setTimeout(() => {
    void retryLicenseStatusNow();
  }, 3000);
}

async function start() {
  window.addEventListener('hashchange', () => {
    if (!state.user || !state.data) {
      state.requestedPage = readRequestedPageFromLocation();
      return;
    }
    const req = readRequestedPageFromLocation();
    if (!req) return;
    if (isPageAuthorized(req)) {
      state.page = req;
      state.accessDeniedNotice = '';
    } else {
      state.accessDeniedNotice = 'غير مصرح بالوصول إلى هذه الصفحة المالية — تم تحويلك إلى نقطة البيع';
      state.page = state.data?.capabilities?.cashierMode ? 'pos' : 'dashboard';
      toast(state.accessDeniedNotice, 'error');
    }
    render();
  });
  try {
    const [boot, license] = await Promise.all([
      api('/api/bootstrap'),
      fetchLicenseStatusSafe(),
    ]);
    state.bootstrap = boot;
    state.license = license;
  } catch (error) {
    // Bootstrap/transport failure is transient on slow Windows boots: stay fail-closed and retry, never fatal.
    state.bootstrap = null;
    state.license = buildRetryableLicenseState(error, 'البرنامج قيد التشغيل، انتظر لحظة.');
    render();
    return;
  }
  if (state.bootstrap?.configured && state.license?.status === 'ACTIVE') {
    try {
      await hydrateAuthenticatedSession();
    } catch (error) {
      state.license = buildRetryableLicenseState(error, 'تعذر تحميل البيانات مؤقتًا. جاري إعادة المحاولة.');
    }
  }
  render();
}

function licenseStatusMeta(lic) {
  const status = lic?.status ?? 'UNLICENSED';
  if (status === 'HARDWARE_UNAVAILABLE') {
    return {
      title: 'جاري التحقق من هوية الجهاز',
      reason: lic?.reason || 'جاري التحقق من الجهاز أثناء تشغيل الويندوز، انتظر لحظة.',
      pillClass: 'status-low',
      pillText: 'جاري التحقق',
    };
  }
  if (status === 'LICENSE_CHECK_RETRYABLE') {
    return {
      title: 'جاري التحقق من حالة الترخيص',
      reason: lic?.reason || 'تعذر التحقق من حالة الترخيص مؤقتًا — يعيد النظام المحاولة تلقائيًا.',
      pillClass: 'status-low',
      pillText: 'إعادة التحقق',
    };
  }
  if (status === 'ACTIVE') {
    return {
      title: 'الترخيص نشط ومفعّل',
      reason: lic.reason || 'النسخة مفعّلة وتعمل بكامل الصلاحيات.',
      pillClass: 'status-complete',
      pillText: 'مفعّل',
    };
  }
  if (status === 'EXPIRED') {
    return {
      title: 'انتهت صلاحية الاشتراك',
      reason: lic?.reason || 'انتهى الاشتراك. أرسل كود الجهاز للدعم الفني للحصول على كود تجديد.',
      pillClass: 'status-low',
      pillText: 'منتهي الصلاحية',
    };
  }
  if (status === 'MACHINE_MISMATCH') {
    return {
      title: 'كود التفعيل غير مطابق لهذا الجهاز',
      reason: lic?.reason || 'هذا الكود خاص بجهاز آخر. انسخ كود هذا الجهاز وأرسله للدعم الفني.',
      pillClass: 'status-low',
      pillText: 'جهاز غير مطابق',
    };
  }
  if (status === 'CLOCK_TAMPERED') {
    return {
      title: 'تاريخ وساعة الجهاز غير صحيحين',
      reason: lic?.reason || 'تاريخ الجهاز متأخر عن آخر تشغيل موثق — اضبط الساعة على التوقيت الصحيح ثم أعد المحاولة.',
      pillClass: 'status-low',
      pillText: 'خطأ في ساعة الجهاز',
    };
  }
  return {
    title: 'تفعيل برنامج رَفّ',
    reason: lic?.reason || 'البرنامج غير مفعّل. انسخ كود الجهاز وأرسله للدعم الفني.',
    pillClass: 'status-low',
    pillText: 'غير مفعّل',
  };
}

function licenseActivationView() {
  const lic = state.license ?? buildRetryableLicenseState(null);
  const meta = licenseStatusMeta(lic);
  const isHardwareUnavailable = isRetryableLicenseStatus(lic);
  const isClockTampered = lic.status === 'CLOCK_TAMPERED';
  const canEmergencyBackup = Boolean(state.user && state.data?.capabilities?.canManageBackups);
  const canEmergencyLogin = Boolean(!state.user && state.bootstrap?.configured && !state.bootstrap?.setupRequired);
  return `<main id="license-activation-screen" class="license-screen" role="dialog" aria-modal="true" aria-labelledby="license-screen-title">
    <section class="license-card">
      <div class="license-card-head">
        <div class="brand-lockup" style="padding:0;"><span class="brand-mark">ر</span><span>رَفّ لإدارة المتاجر</span></div>
        <span class="status-pill ${meta.pillClass}">${meta.pillText}</span>
      </div>
      <div class="license-copy">
        <h1 id="license-screen-title">${escapeHtml(meta.title)}</h1>
        <p id="license-status-reason" class="license-reason-banner" role="alert">${escapeHtml(meta.reason)}</p>
      </div>
      ${isHardwareUnavailable ? `
        <div id="license-hardware-retry-box" class="form-stack">
          <p style="margin:0;color:var(--text-secondary);font-size:var(--fs-13);">جاري التحقق من الاشتراك تلقائيًا، انتظر بضع ثوانٍ أو اضغط إعادة المحاولة.</p>
          <div class="license-actions-row">
            <button type="button" id="retry-license-status-btn" class="button button-primary button-wide">إعادة المحاولة الآن</button>
          </div>
        </div>
      ` : `
        <div class="license-machine-box">
          <label class="license-machine-label">كود الجهاز (أرسله للدعم الفني على واتساب <a href="${escapeHtml(getSupportWhatsapp().url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(getSupportWhatsapp().phone)}</a>)
            <div class="license-machine-row">
              <input id="license-machine-id" type="text" readonly dir="ltr" value="${escapeHtml(lic.machineId || '—')}">
              <button type="button" id="copy-machine-id-btn" class="button button-secondary button-sm">نسخ الكود</button>
            </div>
          </label>
        </div>
        ${isClockTampered ? `
          <form id="clock-reset-form" class="form-stack" style="padding:var(--sp-12);border-radius:var(--r-card);background:var(--accent-tint-6);border:1px solid var(--accent);">
            <strong style="font-size:var(--fs-13);color:var(--ink);">استعادة التوقيت بعد ضبط ساعة الويندوز</strong>
            <p style="margin:0;font-size:var(--fs-13);color:var(--ink-soft);">1) اضبط تاريخ ووقت الجهاز أولًا. 2) أرسل كود الجهاز للدعم الفني والصق كود ضبط الساعة هنا:</p>
            <label>كود إعادة ضبط الساعة
              <textarea id="clock-reset-token-input" name="token" rows="3" dir="ltr" required minlength="20" placeholder="الصق الكود هنا..."></textarea>
            </label>
            <div class="license-actions-row">
              <button type="submit" id="clock-reset-submit-btn" class="button button-primary button-wide">إعادة ضبط ساعة النظام واستكمال العمل</button>
            </div>
          </form>
        ` : ''}
        <form id="license-activation-form" class="form-stack">
          <label>كود التفعيل
            <textarea id="license-token-input" name="token" rows="3" dir="ltr" required minlength="20" placeholder="الصق كود التفعيل هنا..."></textarea>
          </label>
          <div class="license-actions-row">
            <button type="submit" id="activate-license-btn" class="button button-primary button-wide">تفعيل البرنامج</button>
          </div>
        </form>
      `}
      ${(canEmergencyBackup || canEmergencyLogin || state.user) ? `
        <div class="license-footer-actions">
          ${canEmergencyBackup ? '<button type="button" id="license-open-backups-btn" class="button button-secondary button-sm">نسخة احتياطية</button>' : ''}
          ${canEmergencyLogin ? '<button type="button" id="license-open-login-btn" class="button button-secondary button-sm">تسجيل الدخول لتصدير أو استعادة نسخة احتياطية</button>' : ''}
          ${state.user ? '<button type="button" id="license-logout-btn" class="text-action">تسجيل الخروج</button>' : ''}
        </div>
      ` : ''}
    </section>
  </main>`;
}

function bindLicenseActivation() {
  document.querySelector('#retry-license-status-btn')?.addEventListener('click', () => {
    void retryLicenseStatusNow();
  });

  document.querySelector('#copy-machine-id-btn')?.addEventListener('click', async () => {
    const input = document.querySelector('#license-machine-id');
    const val = input?.value ?? '';
    if (!val || val === '—') return;
    try {
      await navigator.clipboard.writeText(val);
      toast('تم نسخ كود الجهاز إلى الحافظة');
    } catch {
      input?.select();
      toast('حدد الكود وانسخه يدويًا من المربع');
    }
  });

  document.querySelector('#clock-reset-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const btn = form.querySelector('#clock-reset-submit-btn');
    const token = String(new FormData(form).get('token') ?? '').trim();
    if (!token) return;
    btn.disabled = true;
    try {
      const updated = await api('/api/license/reset-clock', {
        method: 'POST',
        skipConfirm: true,
        body: JSON.stringify({ token }),
      });
      state.license = updated;
      state.licenseBypassForBackups = false;
      if (state.user) {
        await loadData(state.data?.selectedStoreId).catch(() => {});
      }
      toast('تمت إعادة ضبط الساعة المرجعية للنظام بنجاح');
      render();
    } catch (error) {
      toast(error.message, 'error');
      btn.disabled = false;
    }
  });

  document.querySelector('#license-activation-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const btn = form.querySelector('#activate-license-btn');
    const token = String(new FormData(form).get('token') ?? '').trim();
    if (!token) return;
    btn.disabled = true;
    try {
      const updated = await api('/api/license/activate', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      state.license = updated;
      state.licenseBypassForBackups = false;
      if (state.user) {
        await loadData(state.data?.selectedStoreId).catch(() => {});
      }
      toast('تم تفعيل الاشتراك بنجاح');
      render();
    } catch (error) {
      toast(error.message, 'error');
      btn.disabled = false;
    }
  });

  document.querySelector('#license-open-backups-btn')?.addEventListener('click', () => {
    state.licenseBypassForBackups = true;
    state.page = 'backups';
    render();
  });

  document.querySelector('#license-open-login-btn')?.addEventListener('click', () => {
    state.licenseBypassForLogin = true;
    render();
  });

  document.querySelector('#license-logout-btn')?.addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch (error) {
      if (error?.isCancelled) return;
    }
    state.user = null;
    state.data = null;
    state.licenseBypassForBackups = false;
    state.licenseBypassForLogin = false;
    render();
  });
}

function formatLicensePlanName(name) {
  const cleaned = String(name ?? '').replace(/\bbeta\b/gi, '').replace(/\s{2,}/g, ' ').trim();
  return cleaned || 'اشتراك';
}

function licenseView() {
  const lic = state.license ?? { status: 'UNLICENSED', machineId: '' };
  const meta = licenseStatusMeta(lic);
  const expiresText = lic.expiresAt
    ? formatDateInTz(lic.expiresAt, { dateStyle: 'long' })
    : 'غير محدد';
  const issuedText = lic.issuedAt
    ? formatDateInTz(lic.issuedAt, { dateStyle: 'long' })
    : 'غير محدد';
  const remainingText = lic.status === 'ACTIVE' && lic.daysRemaining !== null
    ? `${lic.daysRemaining} يوم متبقي`
    : meta.pillText;
  return `<div class="page-heading-row">
    <div><p class="page-lead">حالة الاشتراك وكود الجهاز وتجديد التفعيل.</p></div>
    <span class="status-pill ${meta.pillClass}">${meta.pillText}</span>
  </div>
  <div class="compact-kpi-grid">
    <article class="compact-kpi-card ${lic.status === 'ACTIVE' ? 'compact-kpi-positive' : 'compact-kpi-negative'}">
      <div class="compact-kpi-top"><span>حالة الترخيص</span><span class="kpi-tag ${lic.status === 'ACTIVE' ? 'kpi-tag-green' : 'kpi-tag-red'}">${meta.pillText}</span></div>
      <strong class="compact-kpi-value">${escapeHtml(remainingText)}</strong>
      <small>${escapeHtml(meta.reason)}</small>
    </article>
    <article class="compact-kpi-card">
      <div class="compact-kpi-top"><span>تاريخ انتهاء الصلاحية</span><span class="kpi-tag kpi-tag-indigo">${escapeHtml(lic.planName ? formatLicensePlanName(lic.planName) : '—')}</span></div>
      <strong class="compact-kpi-value" style="font-size:var(--fs-16);">${escapeHtml(expiresText)}</strong>
      <small>تاريخ الإصدار: ${escapeHtml(issuedText)} · العميل: ${escapeHtml(lic.customerName || '—')}</small>
    </article>
    <article class="compact-kpi-card">
      <div class="compact-kpi-top"><span>معرف الرخصة</span><span class="kpi-tag kpi-tag-teal">موثّق</span></div>
      <strong class="compact-kpi-value" dir="ltr" style="font-size:var(--fs-14);">${escapeHtml(lic.licenseId || '—')}</strong>
      <small>مرتبط بهذا الجهاز ويعمل بدون إنترنت.</small>
    </article>
  </div>
  <section class="panel compact-panel">
    <div class="panel-heading"><div><h3>كود الجهاز</h3><p>أرسل هذا الكود للدعم الفني عند طلب كود تفعيل جديد أو تجديد الاشتراك.</p></div></div>
    <div class="license-machine-row" style="max-width:520px;">
      <input id="license-page-machine-id" type="text" readonly dir="ltr" value="${escapeHtml(lic.machineId || '—')}">
      <button type="button" id="copy-page-machine-id-btn" class="button button-secondary button-sm">نسخ الكود</button>
    </div>
  </section>
  <section class="panel compact-panel" style="margin-top:var(--sp-16);">
    <div class="panel-heading"><div><h3>تجديد أو تحديث كود التفعيل</h3><p>الصق كود التفعيل الجديد لتجديد الاشتراك فورًا.</p></div></div>
    <form id="renew-license-form" class="form-stack" style="max-width:640px;">
      <label>كود التفعيل الجديد
        <textarea id="renew-license-token-input" name="token" rows="3" dir="ltr" required minlength="20" placeholder="الصق كود التفعيل الجديد هنا..."></textarea>
      </label>
      <div>
        <button type="submit" id="renew-license-submit-btn" class="button button-primary button-sm">تفعيل / تجديد الاشتراك</button>
      </div>
    </form>
  </section>`;
}

function bindLicenseView() {
  document.querySelector('#copy-page-machine-id-btn')?.addEventListener('click', async () => {
    const input = document.querySelector('#license-page-machine-id');
    const val = input?.value ?? '';
    if (!val || val === '—') return;
    try {
      await navigator.clipboard.writeText(val);
      toast('تم نسخ كود الجهاز إلى الحافظة');
    } catch {
      input?.select();
      toast('حدد الكود وانسخه يدويًا من المربع');
    }
  });

  document.querySelector('#renew-license-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const btn = form.querySelector('#renew-license-submit-btn');
    const token = String(new FormData(form).get('token') ?? '').trim();
    if (!token) return;
    btn.disabled = true;
    try {
      const updated = await api('/api/license/activate', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      state.license = updated;
      state.licenseBypassForBackups = false;
      toast('تم تحديث وتفعيل الاشتراك بنجاح');
      render();
    } catch (error) {
      toast(error.message, 'error');
      btn.disabled = false;
    }
  });
}

function render() {
  const root = document.querySelector('#app');
  if (isRetryableLicenseStatus(state.license)) {
    scheduleLicenseHardwareRetry();
  } else {
    clearLicenseHardwareRetry();
  }
  // Fail-closed: anything other than a confirmed ACTIVE license (including a missing state) blocks operations.
  const licenseBlocked = !state.license || state.license.status !== 'ACTIVE';
  const allowEmergencyBackupScreen = Boolean(
    state.licenseBypassForBackups &&
    state.user &&
    state.data?.capabilities?.canManageBackups &&
    state.page === 'backups',
  );
  const allowEmergencyLoginScreen = Boolean(
    state.licenseBypassForLogin &&
    !state.user &&
    state.bootstrap?.configured &&
    !state.bootstrap?.setupRequired,
  );
  if (licenseBlocked && !allowEmergencyBackupScreen && !allowEmergencyLoginScreen) {
    root.innerHTML = licenseActivationView();
    bindLicenseActivation();
    return;
  }
  if (state.bootstrap?.setupRequired) {
    root.innerHTML = setupView();
    bindSetup();
  } else if (!state.bootstrap?.configured) {
    root.innerHTML = `<main class="fatal-state"><div class="brand-mark">ر</div><h1>تعذر تحميل بيانات المتجر</h1><p>راجع إعدادات تشغيل النظام أو قاعدة البيانات.</p></main>`;
  } else if (!state.user) {
    root.innerHTML = loginView();
    bindLogin();
  } else {
    if (!isPageAuthorized(state.page)) {
      state.page = state.data.capabilities.cashierMode ? 'pos' : 'dashboard';
    }
    root.innerHTML = shellView();
    bindShell();
  }
}

function setupView() {
  return `<main class="auth-layout"><section class="auth-story"><div class="brand-lockup"><span class="brand-mark">ر</span><span>رَفّ</span></div><div class="auth-story-copy"><span class="eyebrow">نظام إدارة المتاجر</span><h1>إدارة المبيعات والمخزون والحسابات</h1><p>بيانات المتجر جاهزة. أنشئ حساب المدير للبدء.</p><div class="story-stat"><span class="story-stat-dot"></span>${escapeHtml(state.bootstrap.companyName)} · <bdi>${escapeHtml(state.bootstrap.currency)}</bdi></div></div><div class="auth-story-footer">رَفّ · إدارة المتجر</div></section><section class="auth-form-panel"><div class="auth-form-wrap"><span class="eyebrow eyebrow-dark">الإعداد الأولي</span><h2>إنشاء حساب المدير</h2><p class="auth-subtitle">أدخل بيانات الدخول الخاصة بمدير المتجر</p><form id="setup-form" class="form-stack"><label>اسم المدير<input name="ownerName" required minlength="2" maxlength="100" placeholder="الاسم بالكامل" autocomplete="name"></label><label>اسم المستخدم<input name="ownerUsername" required minlength="3" maxlength="30" pattern="[a-z0-9_]+" placeholder="owner" autocomplete="username"><small>حروف إنجليزية صغيرة وأرقام وشرطة سفلية</small></label><label>كلمة المرور<input name="password" type="password" required minlength="12" maxlength="128" placeholder="12 حرفًا على الأقل" autocomplete="new-password"><small>استخدم كلمة مرور قوية يصعب تخمينها</small></label><label>عبارة استعادة النسخ الاحتياطي (اختياري)<input name="dailyBackupPassphrase" type="password" minlength="12" maxlength="256" placeholder="اتركها فارغة للتوليد التلقائي" autocomplete="new-password"><small>تُستخدم لاستعادة النسخ اليومية على جهاز آخر</small></label><button class="button button-primary button-wide" type="submit">إنشاء الحساب <span>${icon('arrow', 18)}</span></button></form></div></section></main>`;
}

function bindSetup() {
  document.querySelector('#setup-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const button = event.currentTarget.querySelector('button');
    const raw = Object.fromEntries(form);
    const payload = {
      ownerName: raw.ownerName,
      ownerUsername: raw.ownerUsername,
      password: raw.password,
      ...(typeof raw.dailyBackupPassphrase === 'string' && raw.dailyBackupPassphrase.trim()
        ? { dailyBackupPassphrase: raw.dailyBackupPassphrase.trim() }
        : {}),
    };
    button.disabled = true;
    try {
      const setupRes = await api('/api/setup', { method: 'POST', body: JSON.stringify(payload) });
      state.postSetupDailyBackupKey = setupRes?.dailyBackupKey || null;
      state.bootstrap = await api('/api/bootstrap');
      toast('تم إنشاء حساب المدير. سجّل الدخول للبدء.');
      render();
    } catch (error) {
      toast(error.message, 'error');
      button.disabled = false;
    }
  });
}

function loginView() {
  const emergencyNotice = state.licenseBypassForLogin && state.license?.status !== 'ACTIVE'
    ? `<div id="emergency-login-notice" class="license-reason-banner u-mb-12"><span>وضع الطوارئ: سجّل دخولك بحساب المالك لتصدير أو استعادة النسخ الاحتياطية.</span><button type="button" id="back-to-license-btn" class="text-action">العودة للتفعيل</button></div>`
    : '';
  const postSetupKeyBanner = state.postSetupDailyBackupKey
    ? `<div id="post-setup-daily-key-banner" class="callout callout-success u-stack-8 u-mb-12">
        <strong>احفظ مفتاح استعادة النسخ اليومية خارج هذا الجهاز</strong>
        <p>ستحتاج هذا المفتاح لاستعادة النسخ اليومية على أي جهاز آخر:</p>
        <div class="license-machine-row">
          <input id="setup-daily-key-value" type="text" readonly dir="ltr" value="${escapeHtml(state.postSetupDailyBackupKey)}">
          <button type="button" id="copy-setup-daily-key-btn" class="button button-secondary button-sm">نسخ المفتاح</button>
        </div>
      </div>`
    : '';
  return `<main class="auth-layout"><section class="auth-story"><div class="brand-lockup"><span class="brand-mark">ر</span><span>رَفّ</span></div><div class="auth-story-copy"><span class="eyebrow">إدارة المتجر</span><h1>المبيعات والمخزون والحسابات</h1><p>سجّل الدخول لإدارة ${escapeHtml(state.bootstrap.companyName)}.</p><div class="story-stat"><span class="story-stat-dot"></span>بيانات محلية بدون إنترنت · <bdi>${escapeHtml(state.bootstrap.currency)}</bdi></div></div><div class="auth-story-footer">رَفّ · <a href="${escapeHtml(getSupportWhatsapp().url)}" target="_blank" rel="noopener noreferrer" class="text-action">الدعم (واتساب): <bdi>${escapeHtml(getSupportWhatsapp().phone)}</bdi></a></div></section><section class="auth-form-panel"><div class="auth-form-wrap login-form-wrap"><h2>تسجيل الدخول</h2><p class="auth-subtitle">أدخل اسم المستخدم وكلمة المرور</p>${emergencyNotice}${postSetupKeyBanner}<form id="login-form" class="form-stack"><label>اسم المستخدم<input name="username" required maxlength="30" autocomplete="username" placeholder="اسم المستخدم"></label><label>كلمة المرور<input name="password" type="password" required maxlength="128" autocomplete="current-password" placeholder="كلمة المرور"></label><button class="button button-primary button-wide" type="submit">دخول <span>${icon('arrow', 18)}</span></button><button type="button" id="open-forgot-password-btn" class="button button-ghost button-wide">استعادة كلمة مرور المدير</button></form><p class="form-footnote">${escapeHtml(state.bootstrap.companyName)}</p></div></section></main>`;
}

function bindLogin() {
  document.querySelector('#open-forgot-password-btn')?.addEventListener('click', () => {
    void showForgotPasswordModal();
  });

  document.querySelector('#back-to-license-btn')?.addEventListener('click', () => {
    state.licenseBypassForLogin = false;
    render();
  });

  document.querySelector('#copy-setup-daily-key-btn')?.addEventListener('click', async () => {
    const val = document.querySelector('#setup-daily-key-value')?.value ?? '';
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      toast('تم نسخ مفتاح استعادة النسخ الاحتياطية إلى الحافظة');
    } catch {
      document.querySelector('#setup-daily-key-value')?.select();
      toast('انسخ المفتاح يدويًا من المربع أعلاه');
    }
  });

  document.querySelector('#login-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const wasEmergencyLogin = Boolean(state.licenseBypassForLogin);
      const values = Object.fromEntries(new FormData(form));
      const session = await api('/api/login', { method: 'POST', body: JSON.stringify(values) });
      state.user = session.user;
      state.postSetupDailyBackupKey = null;
      state.license = await fetchLicenseStatusSafe();
      state.licenseBypassForLogin = false;
      state.page = session.capabilities?.cashierMode ? 'pos' : 'dashboard';
      const licenseActive = state.license?.status === 'ACTIVE';
      // Fail-closed: only load operational data with a confirmed ACTIVE license, or for an explicit
      // emergency (backup export/restore) login on a definitive, non-retryable license block.
      if (licenseActive || (wasEmergencyLogin && !isRetryableLicenseStatus(state.license))) {
        await loadData();
      }
      if (!licenseActive && wasEmergencyLogin && state.data?.capabilities?.canManageBackups) {
        state.licenseBypassForBackups = true;
        state.page = 'backups';
      } else {
        state.licenseBypassForBackups = false;
        applyRequestedRoute(state.page);
      }
      restorePendingCheckoutForStore();
      render();
    } catch (error) {
      toast(error.message, 'error');
      button.disabled = false;
    }
  });
}

async function showForgotPasswordModal() {
  if (!state.license?.machineId) {
    state.license = await fetchLicenseStatusSafe();
  }
  const machineId = String(state.license?.machineId ?? '').trim();
  const root = getModalRoot();
  root.innerHTML = `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="forgot-password-title"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">استعادة حساب المدير</span><h2 id="forgot-password-title">إعادة تعيين كلمة المرور بكود طوارئ</h2></div><button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button></div><form id="forgot-password-form" class="form-stack modal-form"><p class="auth-subtitle" style="margin:0;">أرسل <strong>كود الجهاز</strong> التالي للدعم الفني (واتساب: <a href="${escapeHtml(getSupportWhatsapp().url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(getSupportWhatsapp().phone)}</a>) ليصدر لك كود طوارئ مؤقت يعمل لمرة واحدة فقط.</p><label>كود الجهاز الخاص بك<div class="license-machine-row"><input id="forgot-machine-id-input" type="text" readonly dir="ltr" value="${escapeHtml(machineId || 'جاري التحميل...')}"><button type="button" id="copy-forgot-machine-id" class="button button-secondary button-sm">نسخ الكود</button></div></label><label>كود الطوارئ المؤقت من الدعم<textarea name="resetToken" rows="3" required dir="ltr" placeholder="الصق كود الطوارئ هنا..."></textarea></label><label>اسم مستخدم المدير (اختياري — يُترك فارغًا للتعرف عليه تلقائيًا)<input name="username" maxlength="30" autocomplete="username" placeholder="اتركه فارغًا أو اكتب اسم المستخدم"></label><label>كلمة المرور الجديدة (12 حرفًا على الأقل)<input name="newPassword" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="أدخل كلمة مرور جديدة من 12 حرفًا على الأقل"></label><label>تأكيد كلمة المرور الجديدة<input name="confirmPassword" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="أعد كتابة كلمة المرور الجديدة"></label><div class="modal-actions"><button type="button" class="button button-secondary" data-close-modal>إلغاء</button><button type="submit" class="button button-primary">تغيير كلمة المرور</button></div></form></section></div>`;

  root.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => { root.innerHTML = ''; }));
  root.querySelector('#copy-forgot-machine-id')?.addEventListener('click', async () => {
    const val = root.querySelector('#forgot-machine-id-input')?.value ?? '';
    if (!val || val.includes('جاري')) return;
    try {
      await navigator.clipboard.writeText(val);
      toast('تم نسخ كود الجهاز — أرسله للدعم الفني');
    } catch {
      root.querySelector('#forgot-machine-id-input')?.select();
      toast('انسخ كود الجهاز يدويًا من المربع أعلاه');
    }
  });

  root.querySelector('#forgot-password-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('[type="submit"]');
    const data = Object.fromEntries(new FormData(form));
    const nextPassword = String(data.newPassword ?? '');
    if (nextPassword.length < 12) {
      toast('كلمة المرور الجديدة يجب أن تكون 12 حرفًا على الأقل', 'error');
      return;
    }
    if (nextPassword !== String(data.confirmPassword ?? '')) {
      toast('كلمتا المرور غير متطابقتين', 'error');
      return;
    }
    submitBtn.disabled = true;
    try {
      const result = await api('/api/auth/vendor-password-reset', {
        method: 'POST',
        skipConfirm: true,
        body: JSON.stringify({
          resetToken: String(data.resetToken ?? '').trim(),
          username: String(data.username ?? '').trim() || undefined,
          newPassword: String(data.newPassword ?? ''),
        }),
      });
      root.innerHTML = '';
      const loginUserInput = document.querySelector('#login-form input[name="username"]');
      if (loginUserInput && result.username) loginUserInput.value = result.username;
      const loginPassInput = document.querySelector('#login-form input[name="password"]');
      if (loginPassInput) {
        loginPassInput.value = '';
        loginPassInput.focus();
      }
      toast(`تم تغيير كلمة مرور المدير (${result.username}) بنجاح — يمكنك تسجيل الدخول الآن.`);
    } catch (error) {
      toast(error.message, 'error');
      submitBtn.disabled = false;
    }
  });
}

function shellView() {
  const isCashier = state.data.user.role === 'CASHIER' || Boolean(state.data.capabilities.cashierMode);
  const cashierAllowedPages = ['pos', 'inventory', 'sales'];
  const visibleNavItems = isCashier ? navItems.filter((item) => cashierAllowedPages.includes(item.id)) : navItems;
  const mobileNavItems = visibleNavItems
    .filter((item) => ['pos', 'sales', 'inventory', 'reports'].includes(item.id))
    .filter((item) => item.id !== 'reports' || state.data.capabilities.canViewAccounting);
  const pageTitle = navItems.find((item) => item.id === state.page)?.label ?? extraPageTitles[state.page] ?? 'الرئيسية';
  const menuExtraItems = `${state.data.capabilities.canManageUsers ? `<button type="button" class="account-menu-item" role="menuitem" data-page="users">${icon('users', 17)}<span>المستخدمون وسجل الحضور</span></button>` : ''}${state.data.capabilities.canManageBackups ? `<button type="button" class="account-menu-item" role="menuitem" data-page="backups">${icon('store', 17)}<span>النسخ الاحتياطي اليومي</span></button>` : ''}<button type="button" class="account-menu-item" role="menuitem" data-page="license">${icon('clock', 17)}<span>الاشتراك والترخيص</span></button>${state.data.capabilities.canViewAuditLogs ? `<button type="button" class="account-menu-item" role="menuitem" data-page="audit-logs">${icon('scan', 17)}<span>سجل المراجعة والأمان</span></button>` : ''}`;
  const activeShift = state.data.activeShift;
  const shiftControl = activeShift ? `
    <button type="button" id="header-end-shift-btn" class="button button-sm button-shift-active" title="الشيفت مفتوحة حالياً، اضغط لإنهائها وتقفيل الدرج">
      ${icon('clock', 15)}<span>إنهاء الشيفت (${escapeHtml(activeShift.shiftNumber)})</span>
    </button>
  ` : `
    <button type="button" id="header-start-shift-btn" class="button button-sm button-shift-start shift-start-cta" title="بدء شيفت جديد وتسجيل الحضور">
      ${icon('play', 15)}<span>بدء الشيفت (تسجيل الحضور)</span>
    </button>
  `;
  const { totalCount: totalAlertsCount } = computeSystemAlerts(state.data);

  const licenseExpiryBanner = state.license?.status === 'ACTIVE' && state.license.daysRemaining !== null && state.license.daysRemaining <= 7
    ? `<div id="license-expiry-banner" class="license-expiry-banner" role="status"><span>تنبيه: يتبقى <bdi>${state.license.daysRemaining}</bdi> يوم على انتهاء اشتراك رَفّ (${escapeHtml(formatLicensePlanName(state.license.planName))}). يرجى التجديد لتجنب توقف العمليات.</span><button type="button" class="button button-secondary button-sm" data-page="license">تجديد الاشتراك</button></div>`
    : '';
  const licenseBypassBanner = state.license?.status !== 'ACTIVE' && state.licenseBypassForBackups
    ? `<div id="license-unlicensed-backup-banner" class="license-expiry-banner license-expiry-banner-critical" role="alert"><span>وضع الطوارئ: الاشتراك غير نشط حاليًا — يمكنك تصدير نسخة احتياطية فقط حتى إتمام التفعيل.</span><button type="button" class="button button-primary button-sm" id="license-return-activation-btn">العودة لشاشة التفعيل</button></div>`
    : '';
  const betaPreviewBanner = state.data.developmentResetAvailable
    ? `<div class="license-expiry-banner" role="status"><span>بيئة تجربة مستقلة${state.license?.daysRemaining !== null && state.license?.daysRemaining !== undefined ? ` · متبقي ${state.license.daysRemaining} يوم` : ''}.</span><button type="button" class="button button-danger button-sm" id="banner-development-reset">مسح جميع البيانات</button></div>`
    : '';
  const deniedBanner = state.accessDeniedNotice
    ? `<div role="alert" class="callout callout-danger"><span>${escapeHtml(state.accessDeniedNotice)}</span><button type="button" class="text-action" id="dismiss-access-denied">إغلاق</button></div>`
    : '';
  const mirrorRecoveryBanner = state.data.capabilities?.canManageBackups && state.data.backupSafety?.lastMirrorStatus === 'UNCONFIGURED' && state.page !== 'backups'
    ? `<div id="mirror-recovery-warning-banner" class="license-expiry-banner license-expiry-banner-critical" role="alert"><span>النسخ الاحتياطي الخارجي غير مُعد بعد. احفظ مسارًا خارجيًا ومفتاح الاستعادة بعيدًا عن الجهاز.</span><button type="button" class="button button-primary button-sm" data-page="backups">إعداد النسخ الخارجي</button></div>`
    : '';
  const searchShortcutLabel = 'Ctrl+K';
  const selectedStore = state.data.stores.find((store) => store.id === state.data.selectedStoreId) ?? state.data.stores[0];
  const storeControlMarkup = state.data.stores.length> 1
      ? `<label class="store-select-wrap">${icon('store', 16)}<select id="store-select" ${state.data.user.storeId ? 'disabled' : ''}>${state.data.stores.map((store) => `<option value="${escapeHtml(store.id)}" ${store.id === state.data.selectedStoreId ? 'selected' : ''}>${escapeHtml(store.name)}</option>`).join('')}</select><span class="select-arrow" aria-hidden="true">${icon('chevron', 14)}</span></label>`
    : `<div class="store-select-wrap store-badge-static" title="${escapeHtml(selectedStore?.name ?? '')}">${icon('store', 16)}<span class="store-badge-name">${escapeHtml(selectedStore?.name ?? '')}</span></div>`;
  return `<aside class="sidebar"><div class="sidebar-brand"><span class="brand-mark">ر</span><span>رَفّ</span></div><div class="workspace-pill"><span class="workspace-dot"></span><span>${escapeHtml(state.data.company.name)}</span></div><div class="nav-caption">القائمة الرئيسية</div><nav class="main-nav">${visibleNavItems.filter((item) => item.id !== 'expenses' || state.data.capabilities.canViewExpenses).filter((item) => item.id !== 'monthly-expenses' || state.data.capabilities.canViewMonthlyExpenses).filter((item) => item.id !== 'financial-map' || state.data.capabilities.canViewAccounting).filter((item) => item.id !== 'reports' || state.data.capabilities.canViewAccounting).filter((item) => item.id !== 'top-products' || state.data.capabilities.canViewSales).filter((item) => item.id !== 'users' || state.data.capabilities.canManageUsers).filter((item) => item.id !== 'inventory' || state.data.capabilities.canViewInventory).filter((item) => item.id !== 'stocktake' || state.data.capabilities.canAdjustInventory).filter((item) => item.id !== 'products' || state.data.capabilities.canManageCatalog).filter((item) => item.id !== 'suppliers' || state.data.capabilities.canManageCatalog).filter((item) => item.id !== 'sales' || state.data.capabilities.canViewSales).map((item) => `<button class="nav-item ${state.page === item.id ? 'active' : ''}" data-page="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.label)}" title="${escapeHtml(item.label)}">${icon(item.icon, 19)}<span>${escapeHtml(item.label)}</span>${item.id === 'pos' ? '<kbd>F2</kbd>' : ''}</button>`).join('')}</nav><div class="sidebar-bottom"><div class="account-control"><div class="sidebar-user"><div class="avatar">${escapeHtml((state.data.user.fullName ?? state.user.fullName ?? '\u0645').slice(0, 1))}</div><div class="sidebar-user-copy"><strong>${escapeHtml(state.data.user.fullName ?? state.user.fullName ?? '\u0645\u062f\u064a\u0631 \u0627\u0644\u0646\u0638\u0627\u0645')}</strong><small>${escapeHtml(roleLabel(state.data.user.role))}</small></div><button type="button" id="account-menu-toggle" class="user-menu" aria-label="\u062e\u064a\u0627\u0631\u0627\u062a \u0627\u0644\u062d\u0633\u0627\u0628" aria-haspopup="menu" aria-expanded="false" title="\u062e\u064a\u0627\u0631\u0627\u062a \u0627\u0644\u062d\u0633\u0627\u0628">${icon('more', 19)}</button></div><div id="account-menu" class="account-menu" role="menu" hidden>${menuExtraItems}<a class="account-menu-item account-menu-whatsapp" role="menuitem" href="${escapeHtml(getSupportWhatsapp().url)}" target="_blank" rel="noopener noreferrer">${icon('message', 17)}<span>تواصل مع الدعم (واتساب)<small class="support-phone-sub">${escapeHtml(getSupportWhatsapp().phone)}</small></span></a><button type="button" id="theme-toggle" class="account-menu-item" role="menuitem">${icon(getTheme() === 'dark' ? 'sun' : 'moon', 17)}<span>${getTheme() === 'dark' ? '\u0627\u0644\u0648\u0636\u0639 \u0627\u0644\u0641\u0627\u062a\u062d' : '\u0627\u0644\u0648\u0636\u0639 \u0627\u0644\u062f\u0627\u0643\u0646'}</span></button><button type="button" id="change-password" class="account-menu-item" role="menuitem">${icon('users', 17)}<span>\u062a\u063a\u064a\u064a\u0631 \u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631</span></button><button type="button" id="logout-button" class="account-menu-item" role="menuitem">${icon('logout', 17)}<span>\u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062e\u0631\u0648\u062c</span></button></div></div></div></aside><main class="main-area"><header class="topbar"><div class="topbar-title"><div class="breadcrumb">مساحة العمل <span>/</span> ${escapeHtml(pageTitle)}</div><h1>${escapeHtml(pageTitle)}</h1></div><div class="topbar-actions">${shiftControl}<label class="global-search">${icon('search', 18)}<input id="global-search" placeholder="بحث" value="${escapeHtml(state.query)}"><kbd><bdi>${searchShortcutLabel}</bdi></kbd></label><button type="button" class="icon-button notification-button ${totalAlertsCount> 0 ? 'has-alerts' : ''}" id="global-notifications-btn" aria-label="التنبيهات" title="${totalAlertsCount> 0 ? `لديك ${totalAlertsCount} تنبيهات عاجلة` : 'التنبيهات'}">${icon('bell', 19)}${totalAlertsCount> 0 ? `<span class="notif-count-badge">${totalAlertsCount> 99 ? '99+' : totalAlertsCount}</span>` : ''}</button><span class="topbar-divider"></span>${storeControlMarkup}</div></header><section class="page-content">${betaPreviewBanner}${licenseBypassBanner}${licenseExpiryBanner}${mirrorRecoveryBanner}${deniedBanner}${pageView()}</section></main><nav class="mobile-bottom-nav" aria-label="التنقل الرئيسي">${mobileNavItems.map((item) => `<button type="button" class="mobile-nav-item ${state.page === item.id ? 'active' : ''}" data-page="${escapeHtml(item.id)}" aria-current="${state.page === item.id ? 'page' : 'false'}">${icon(item.icon, 19)}<span>${escapeHtml(item.label)}</span></button>`).join('')}</nav>`;
}

function roleLabel(role) {
  return ({ OWNER: 'مدير النظام', STORE_MANAGER: 'مدير فرع', CASHIER: 'كاشير', AUDITOR: 'مراجع' })[role] ?? role;
}

function pageView() {
  if (state.page === 'license') return licenseView();
  if (state.data.capabilities.cashierMode) {
    if (state.page === 'inventory') return inventoryView();
    if (state.page === 'sales') return salesView();
    return posView();
  }
  if (state.page === 'pos') return posView();
  if (state.page === 'inventory') return inventoryView();
  if (state.page === 'stocktake' && state.data.capabilities.canAdjustInventory) return stocktakeView();
  if (state.page === 'sales') return salesView();
  if (state.page === 'shifts') return shiftsView();
  if (state.page === 'suppliers') return suppliersView();
  if (state.page === 'expenses' && state.data.capabilities.canViewExpenses) return expensesView();
  if (state.page === 'monthly-expenses' && state.data.capabilities.canViewMonthlyExpenses) return expensesView();
  if (state.page === 'financial-map' && state.data.capabilities.canViewAccounting) return financialMapView();
  if (state.page === 'accounting' && state.data.capabilities.canViewAccounting) return accountingView();
  if (state.page === 'reports' && state.data.capabilities.canViewAccounting) return profitLossView();
  if (state.page === 'top-products' && state.data.capabilities.canViewSales) return topProductsView();
  if (state.page === 'backups' && state.data.capabilities.canManageBackups) return backupView();
  if (state.page === 'users' && state.data.capabilities.canManageUsers) return usersView(); if (state.page === 'audit-logs' && state.data.capabilities.canViewAuditLogs) return auditLogsView();
  return dashboardView();
}

function userRoleLabel(role) {
  return ({ OWNER: '\u0645\u0627\u0644\u0643 \u0627\u0644\u0646\u0638\u0627\u0645', STORE_MANAGER: '\u0645\u062f\u064a\u0631 \u0641\u0631\u0639', CASHIER: '\u0643\u0627\u0634\u064a\u0631', AUDITOR: '\u0645\u0631\u0627\u062c\u0639' })[role] ?? role;
}
const auditActionLabels = {
  ACCOUNTING_PERIOD_CLOSED: 'إقفال فترة محاسبية', ATTENDANCE_CHECK_IN: 'تسجيل الحضور',
  AUTH_LOGIN_FAILED: 'محاولة دخول فاشلة', AUTH_LOGIN_SUCCESS: 'تسجيل الدخول بنجاح', AUTH_LOGOUT: 'تسجيل الخروج',
  BACKUP_EXPORTED: 'تصدير نسخة احتياطية', BACKUP_MIRROR_SYNCED: 'مزامنة النسخة الخارجية', BACKUP_SETTINGS_UPDATED: 'تحديث إعدادات النسخ الاحتياطي',
  CATEGORY_UPDATED: 'تحديث تصنيف', CLOCK_WATERMARK_RESET_BY_VENDOR_TOKEN: 'إعادة ضبط وقت النظام بترخيص المورد',
  DAILY_BACKUP_CREATED: 'إنشاء نسخة يومية', DAILY_BACKUP_KEY_EXPORT_FAILED: 'فشل تصدير مفتاح النسخة اليومية',
  DAILY_BACKUP_KEY_EXPORTED: 'تصدير مفتاح النسخة اليومية', DAILY_BACKUP_MASTER_KEY_FAILED: 'فشل تعيين مفتاح النسخ الاحتياطي',
  DAILY_BACKUP_MASTER_KEY_SET: 'تعيين مفتاح النسخ الاحتياطي', DAILY_BACKUP_MASTER_KEY_UPDATED: 'تحديث مفتاح النسخ الاحتياطي',
  DEV_OPERATIONAL_DATA_RESET: 'إعادة ضبط بيانات التشغيل التجريبية', EXPENSE_DELETED: 'حذف مصروف', EXPENSE_UPDATED: 'تعديل مصروف',
  INVENTORY_ADJUSTED: 'تسوية مخزون', INVENTORY_DAMAGE_RECORDED: 'تسجيل تالف مخزون', INVENTORY_TRANSFERRED: 'تحويل مخزون بين الفروع',
  LICENSE_ACTIVATED: 'تفعيل الترخيص', OPENING_BALANCE_POSTED: 'تسجيل أرصدة افتتاحية', OPENING_INVENTORY_IMPORTED: 'استيراد مخزون افتتاحي',
  OWNER_PASSWORD_RESET_BY_VENDOR_TOKEN: 'إعادة تعيين كلمة مرور المالك بترخيص المورد', OWNER_SETUP: 'إعداد حساب المالك',
  PASSWORD_CHANGED: 'تغيير كلمة المرور', PRODUCT_CREATED: 'إضافة منتج', PRODUCT_UPDATED: 'تعديل منتج',
  PURCHASE_RECORDED: 'تسجيل فاتورة شراء', PURCHASE_UPDATED: 'تعديل فاتورة شراء', RECURRING_OBLIGATION_UPDATED: 'تعديل التزام شهري',
  SALE_COMPLETED: 'إتمام عملية بيع', SALE_EXCHANGED: 'استبدال منتج', SHIFT_CLOSED: 'إغلاق شيفت', SHIFT_SCHEDULE_UPDATED: 'تعديل جدول الشيفتات',
  STOCKTAKE_CANCELLED: 'إلغاء جلسة جرد', STOCKTAKE_COMMITTED: 'اعتماد الجرد', STOCKTAKE_CREATED: 'بدء جلسة جرد',
  STORE_CREATED: 'إضافة فرع', STORE_UPDATED: 'تعديل فرع', SUPPLIER_OPENING_DEBT_RECORDED: 'تسجيل مديونية افتتاحية لتاجر',
  SUPPLIER_OPENING_DEBT_UPDATED: 'تعديل مديونية افتتاحية لتاجر', SUPPLIER_PAYMENT_DELETED: 'حذف سداد تاجر',
  SUPPLIER_PAYMENT_RECORDED: 'تسجيل سداد تاجر', SUPPLIER_PAYMENT_UPDATED: 'تعديل سداد تاجر',
  SUPPLIER_REFUND_RECEIVED: 'استلام رد نقدي من تاجر', SUPPLIER_RETURN_RECORDED: 'تسجيل مرتجع لتاجر', SUPPLIER_UPDATED: 'تعديل بيانات تاجر',
  TREASURY_TRANSFERRED: 'تحويل بين الدرج والخزينة والبنك', USER_CREATED: 'إضافة مستخدم', USER_UPDATED: 'تعديل مستخدم',
};

function auditActionLabel(action) {
  return auditActionLabels[action] ?? 'عملية مسجلة';
}

function auditLogsView() {
  const verification = state.auditChainVerification;
  const entries = state.auditLogs ?? [];
  const badge = verification ? `<span class="status-pill ${verification.valid ? 'status-complete' : 'status-low'}">${verification.valid ? `السجل سليم (${verification.checkedCount} عملية)` : 'تحذير: يوجد تعارض في سجل المراجعة'}</span>` : '<span class="status-pill">جاري التحقق من السلسلة...</span>';
  const rows = entries.map((entry) => `<tr><td class="num"><strong><bdi>#${entry.sequenceNo}</bdi></strong></td><td><bdi>${escapeHtml(employeeDateLabel(entry.createdAt, true))}</bdi></td><td><strong>${escapeHtml(entry.actorUsername)}</strong> <small>(${escapeHtml(userRoleLabel(entry.actorRole))})</small></td><td><span class="sku-code">${escapeHtml(auditActionLabel(entry.action))}</span></td><td>${escapeHtml(entry.summary)}</td><td class="col-secondary"><span class="sku-code" title="${escapeHtml(entry.entryHash)}"><bdi>${escapeHtml(entry.entryHash.slice(0, 12))}…</bdi></span></td></tr>`).join('');
  return `<section class="panel panel-flat-table"><div class="panel-heading"><div><h3>سجل المراجعة والأمان</h3><p>سجل محفوظ لجميع العمليات المهمة ولا يمكن تعديله.</p></div>${badge}</div>${rows ? `<div class="table-scroll"><table><thead><tr><th class="num">#</th><th>التوقيت</th><th>المستخدم</th><th>نوع العملية</th><th>البيان</th><th class="col-secondary">رمز التحقق</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty-row">لا توجد سجلات مراجعة حالية</div>'}</section>`;
}

function invalidateFinancialCaches() {
  state.report = null;
  state.reportKey = null;
  state.reportOffset = 0;
  state.productStats = null;
  state.supplierStats = null;
  state.analyticsKey = null;
  state.salesHistory = null;
  state.salesSummary = null;
  state.salesSummaryKey = null;
  state.returnsHistory = null;
  state.returnsHistoryTotal = 0;
  state.returnsTotalAmount = null;
  state.returnsKey = null;
  state.purchasesHistory = null;
  state.purchasesHistoryTotal = 0;
  state.purchasesSummary = null;
  state.purchasesSuppliers = null;
  state.purchasesKey = null;
  state.shiftsData = null;
  state.financialMap = null;
  state.financialMapKey = null;
  state.growthForecast = null;
  state.growthForecastKey = null;
  state.growthForecastError = null;
  state.reportError = null;
  state.financialMapError = null;
  state.salesHistoryError = null;
  state.returnsHistoryError = null;
  state.monthlyDirectExpensesKey = null;
  state.monthlyDirectExpenses = null;
  state.monthlyDirectExpensesError = null;
}

function accountingView() {
  return profitLossView();
}

function invalidateUsersDerivedCache() {
  invalidateFinancialCaches();
}

function formatShiftTime12h(hhmm) {
  if (!hhmm || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return 'غير محدد';
  const [hh, mm] = hhmm.split(':').map(Number);
  const suffix = hh>= 12 ? 'م' : 'ص';
  const h12 = hh % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${suffix}`;
}

function formatAttendanceMinutesAr(minutes) {
  const mins = Math.max(0, Math.round(Number(minutes) || 0));
  if (mins === 0) return '0 دقيقة';
  if (mins < 60) return `${mins} دقيقة`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs} ساعة و ${rem} دقيقة` : `${hrs} ساعة`;
}

function formatYearMonthAr(ym) {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || '';
  const [y, m] = ym.split('-').map(Number);
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { year: 'numeric', month: 'long' }).format(new Date(y, m - 1, 1));
}

function currentLocalMonthStr() {
  return localDateIso().slice(0, 7);
}

function formatLocalDayDateAr(dateStr, createdAtIso) {
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d)));
  }
  return formatDateInTz(createdAtIso, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
}

function formatTodayAttendancePill(att, user) {
  if (user.role === 'OWNER') {
    return `<span class="status-pill" style="opacity:0.7;font-size:var(--fs-12);">${userRoleLabel(user.role)}</span>`;
  }
  if (!att) {
    return `<span class="status-pill status-low" style="font-size:var(--fs-12);">لم يحضر اليوم بعد</span>`;
  }
  const timeText = att.arrivalTime
    ? formatShiftTime12h(att.arrivalTime)
    : formatTimeInTz(att.createdAt);
  const multiBadge = att.checkInCount> 1 ? ` <small class="att-repeat-hint">(${att.checkInCount} دخول)</small>` : '';
  if (att.isLate) {
    return `<span class="status-pill status-danger" style="font-size:var(--fs-12);font-weight:var(--fw-semibold);">متأخر +${att.lateMinutes} د (${timeText})${multiBadge}</span>`;
  }
  if (user.shiftStartTime) {
    return `<span class="status-pill status-complete" style="font-size:var(--fs-12);font-weight:var(--fw-semibold);">في الموعد (${timeText})${multiBadge}</span>`;
  }
  return `<span class="status-pill status-complete" style="font-size:var(--fs-12);font-weight:var(--fw-semibold);">حاضر اليوم (${timeText})${multiBadge}</span>`;
}

function usersView() {
  const users = state.data.users ?? [];
  const todayAttendance = state.data.todayAttendance ?? [];
  const staffUsers = users.filter((u) => u.role !== 'OWNER');
  const activeUsersCount = users.filter((u) => u.isActive).length;

  // Deduplicate by userId on the UI too as defense-in-depth and exclude OWNER.
  const uniqueAttByUser = new Map();
  for (const a of todayAttendance) {
    if (!a?.userId || uniqueAttByUser.has(a.userId)) continue;
    const matched = users.find((u) => u.id === a.userId);
    if (matched?.role === 'OWNER') continue;
    uniqueAttByUser.set(a.userId, a);
  }
  const presentCount = uniqueAttByUser.size;
  const lateTodayCount = [...uniqueAttByUser.values()].filter((a) => a.isLate).length;
  const sampleScheduledStaff = staffUsers.find((u) => u.shiftStartTime);
  const scheduleSummaryLabel = sampleScheduledStaff
    ? `${formatShiftTime12h(sampleScheduledStaff.shiftStartTime)}${sampleScheduledStaff.lateGraceMinutes ? ` (سماح ${sampleScheduledStaff.lateGraceMinutes} د)` : ''}`
    : 'غير محدد';

  const rows = users.map((user) => {
    const isOwner = user.role === 'OWNER';
    const storeOptions = `${state.data.user.role === 'OWNER' ? `<option value="" ${!user.storeId ? 'selected' : ''}>كل الفروع</option>` : ''}${state.data.stores.map((store) => `<option value="${store.id}" ${user.storeId === store.id ? 'selected' : ''}>${escapeHtml(store.name)}</option>`).join('')}`;
    const att = uniqueAttByUser.get(user.id);
    const attBadge = formatTodayAttendancePill(att, user);
    const shiftBadge = isOwner
      ? '<span class="muted-cell">—</span>'
      : (user.shiftStartTime
        ? `<span class="sku-code">${formatShiftTime12h(user.shiftStartTime)}${user.lateGraceMinutes ? ` (+${user.lateGraceMinutes} د)` : ''}</span>`
        : '<span class="status-pill" style="opacity:0.75;font-size:var(--fs-12);">غير محدد</span>');
    const historyBtn = isOwner
      ? '<span class="muted-cell">—</span>'
      : `<button type="button" class="button button-secondary button-sm view-attendance-btn" data-user-id="${user.id}" data-user-name="${escapeHtml(user.fullName)}">كشف الحضور</button>`;

    const roleField = isOwner
      ? '<span class="status-pill status-complete" style="font-weight:var(--fw-semibold);">مالك النظام</span><input type="hidden" name="role" value="OWNER">'
      : '<select name="role" aria-label="صلاحية المستخدم"><option value="CASHIER" selected>كاشير</option></select>';

    const searchTokens = escapeHtml(`${user.fullName} ${user.username} ${userRoleLabel(user.role)}`.toLowerCase());
    return `<tr data-user-search-row="${searchTokens}"><td><button type="button" class="user-detail-button" data-user-details="${user.id}">${escapeHtml(user.fullName)}<small>${escapeHtml(user.username)}</small></button></td><td class="col-secondary"><span class="status-pill">${userRoleLabel(user.role)}</span></td><td class="col-secondary">${shiftBadge}</td><td>${attBadge}</td><td class="col-secondary"><span class="status-pill ${user.isActive ? 'status-complete' : 'status-low'}">${user.isActive ? 'نشط' : 'موقوف'}</span></td><td>${historyBtn}</td><td><form class="user-update-form" data-user-id="${user.id}">${roleField}<select name="storeId" aria-label="فرع المستخدم">${storeOptions}</select><label class="user-active-toggle"><input type="checkbox" name="isActive" ${user.isActive ? 'checked' : ''}>نشط</label><button class="button button-secondary button-sm" type="submit">حفظ</button></form></td></tr>`;
  }).join('');
  const storeOptions = state.data.stores.map((store) => `<option value="${store.id}">${escapeHtml(store.name)}</option>`).join('');
  const staffOptions = staffUsers.map((u) => `<option value="${u.id}">${escapeHtml(u.fullName)} (${escapeHtml(u.username)})</option>`).join('');

  return `<div class="page-heading-row"><div><p class="page-lead">إدارة حسابات الكاشير، ضبط مواعيد بدء الشيفت، ومتابعة الحضور والتأخير الشهري بمرونة.</p></div></div>
    <div class="inventory-summary" style="margin-bottom:var(--sp-12);">
      <div class="inventory-summary-card">
        <span class="summary-badge summary-indigo">${icon('users', 18)}</span>
        <div><small>إجمالي فريق العمل</small><strong>${activeUsersCount} موظف نشط</strong></div>
      </div>
      <div class="inventory-summary-card">
        <span class="summary-badge summary-teal">${icon('check', 18)}</span>
        <div><small>الحضور الفعلي اليوم</small><strong>${presentCount} موظف حاضر</strong></div>
      </div>
      <div class="inventory-summary-card">
        <span class="summary-badge ${lateTodayCount> 0 ? 'summary-amber' : 'summary-teal'}">${icon('clock', 18)}</span>
        <div><small>المتأخرون اليوم</small><strong>${lateTodayCount} موظف</strong></div>
      </div>
      <div class="inventory-summary-card">
        <span class="summary-badge summary-indigo">${icon('calendar', 18)}</span>
        <div><small>موعد بدء الشيفت</small><strong>${scheduleSummaryLabel}</strong></div>
      </div>
    </div>

    <div class="users-tools-grid">
      <details class="panel compact-disclosure" id="shift-schedule-disclosure">
        <summary>
          <span><strong>مواعيد بدء الشيفت وسماح التأخير</strong><small>حدد ساعة بدء الشيفت لاحتساب أيام التأخير تلقائياً في كشف الحضور</small></span>
          <span class="status-pill ${sampleScheduledStaff ? 'status-complete' : ''}">${scheduleSummaryLabel}</span>
        </summary>
        <div class="disclosure-content">
          <form id="shift-schedule-form" class="shift-schedule-form">
            <label><span>تطبيق على</span><select name="targetUserId" id="schedule-target-select"><option value="__ALL_STAFF__">جميع الموظفين النشطين (${staffUsers.filter((u) => u.isActive).length})</option>${staffOptions}</select></label>
            <label><span>موعد بدء الشيفت</span><input name="shiftStartTime" id="schedule-start-input" type="time" value="${escapeHtml(sampleScheduledStaff?.shiftStartTime ?? '09:00')}" required></label>
            <label><span>سماح التأخير (دقائق)</span><input name="lateGraceMinutes" id="schedule-grace-input" type="number" min="0" max="180" value="${Number(sampleScheduledStaff?.lateGraceMinutes ?? 10)}" required></label>
            <div class="shift-schedule-actions">
              <button class="button button-primary" type="submit">حفظ الموعد</button>
              <button class="button button-secondary" type="button" id="clear-shift-schedule-btn">إلغاء التحديد</button>
            </div>
          </form>
        </div>
      </details>

      <details class="panel compact-disclosure" id="user-create-disclosure" ${staffUsers.length === 0 ? 'open' : ''}>
        <summary>
          <span><strong>إضافة كاشير أو موظف جديد</strong><small>إنشاء بيانات الدخول وتعيين الفرع وموعد بدء الشيفت اختيارياً</small></span>
          <span class="status-pill">+ حساب جديد</span>
        </summary>
        <div class="disclosure-content">
          <form id="user-create-form" class="user-create-form">
            <label><span>الاسم الكامل</span><input name="fullName" required minlength="2" maxlength="100" placeholder="مثال: أحمد محمد" autocomplete="name"></label>
            <label><span>رقم الهاتف</span><input name="phone" type="tel" maxlength="32" autocomplete="tel" placeholder="مثال: 01012345678"></label>
            <label><span>اسم المستخدم</span><input name="username" required minlength="3" maxlength="30" pattern="[a-z0-9_]+" autocomplete="username" placeholder="ahmed_01"><small>أحرف إنجليزية صغيرة وأرقام وشرطة سفلية فقط.</small></label>
            <label><span>كلمة المرور المؤقتة</span><input name="password" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="12 حرفًا على الأقل"><small>كلمة قوية، ويمكن للموظف تغييرها من حسابه.</small></label>
            <label><span>الدور والصلاحية</span><select name="role" required><option value="CASHIER" selected>كاشير (نقطة البيع والمخزون والمبيعات)</option></select></label>
            <label><span>الفرع</span><select name="storeId" id="user-store-select">${state.data.user.role === 'OWNER' ? '<option value="">كل الفروع</option>' : ''}${storeOptions}</select></label>
            <label><span>تاريخ بدء العمل</span><input name="employmentStartDate" type="date" value="${new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)}" required></label>
            <label><span>موعد بدء الشيفت (اختياري)</span><input name="shiftStartTime" type="time" value="${escapeHtml(sampleScheduledStaff?.shiftStartTime ?? '09:00')}"></label>
            <label><span>سماح التأخير (دقائق)</span><input name="lateGraceMinutes" type="number" min="0" max="180" value="${Number(sampleScheduledStaff?.lateGraceMinutes ?? 10)}"></label>
            <div class="user-create-actions"><span>تأكد من اختيار الفرع المناسب قبل إنشاء الحساب.</span><button class="button button-primary" type="submit">${icon('plus', 17)} إنشاء حساب الكاشير</button></div>
          </form>
        </div>
      </details>
    </div>

    <section class="panel products-panel">
      <div class="panel-heading users-panel-heading">
        <div><h3>الموظفون ومتابعة الحضور</h3><p>${users.length} حساب مسجل · اضغط «كشف الحضور» لعرض السجل الشهري وأيام التأخير</p></div>
        <div class="users-filter-bar"><input id="users-search-input" type="search" placeholder="بحث" aria-label="بحث في الموظفين"></div>
      </div>
      ${rows ? `<div class="table-scroll users-table-scroll"><table><thead><tr><th>الاسم</th><th class="col-secondary">الدور</th><th class="col-secondary">موعد الشيفت</th><th>حضور اليوم</th><th class="col-secondary">الحالة</th><th>كشف الحضور</th><th>الإدارة</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="state-block"><strong>لا يوجد موظفون مسجلون</strong><p>أضف حساب كاشير لمتابعة الحضور والمبيعات لكل موظف.</p></div>`}
    </section>`;
}

function employeeDateLabel(value, includeTime = false) {
  if (!value) return 'غير مسجل';
  const date = new Date(includeTime ? value : `${value}T00:00:00.000Z`);
  if (Number.isNaN(date.valueOf())) return 'غير مسجل';
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    dateStyle: 'medium',
    ...(includeTime ? { timeStyle: 'short' } : {}),
    timeZone: includeTime ? businessTimeZone() : 'UTC',
  }).format(date);
}

function employeeTenure(value) {
  if (!value) return '\u063a\u064a\u0631 \u0645\u0633\u062c\u0644';
  const start = new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(start.valueOf())) return '\u063a\u064a\u0631 \u0645\u0633\u062c\u0644';
  const today = new Date();
  let months = Math.max(0, (today.getUTCFullYear() - start.getUTCFullYear()) * 12 + today.getUTCMonth() - start.getUTCMonth());
  if (today.getUTCDate() < start.getUTCDate()) months = Math.max(0, months - 1);
  const years = Math.floor(months / 12), remainder = months % 12;
  if (years && remainder) return `${years} \u0633\u0646\u0629 \u0648 ${remainder} \u0634\u0647\u0631`;
  if (years) return `${years} \u0633\u0646\u0629`;
  return `${remainder} \u0634\u0647\u0631`;
}

function showEmployeeDetails(user) {
  const root = getModalRoot();
  const storeName = state.data.stores.find((store) => store.id === user.storeId)?.name ?? 'كل الفروع';
  const att = (state.data.todayAttendance ?? []).find((a) => a.userId === user.id);
  const isEmp = user.role !== 'OWNER';
  const attTimeLabel = att ? (att.arrivalTime ? formatShiftTime12h(att.arrivalTime) : formatTimeInTz(att.createdAt)) : '';
  const attText = isEmp
    ? (att ? (att.isLate ? `متأخر +${att.lateMinutes} د (${attTimeLabel})` : `حاضر (${attTimeLabel})`) : 'لم يحضر اليوم بعد')
    : 'إدارة / مالك';
  const shiftLabel = user.shiftStartTime ? `${formatShiftTime12h(user.shiftStartTime)} (سماح ${user.lateGraceMinutes ?? 0} د)` : 'غير محدد';
  root.innerHTML = `<div class="modal-backdrop"><section class="modal-card employee-profile-card" role="dialog" aria-modal="true" aria-labelledby="employee-profile-title"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">ملف الموظف</span><h2 id="employee-profile-title">${escapeHtml(user.fullName)}</h2></div><button type="button" class="modal-close" data-close-employee aria-label="إغلاق">×</button></div><div class="employee-profile-body"><div class="employee-profile-meta"><div class="employee-meta-item"><small>اسم المستخدم</small><strong>${escapeHtml(user.username)}</strong></div><div class="employee-meta-item"><small>الدور الوظيفي</small><strong>${userRoleLabel(user.role)}</strong></div><div class="employee-meta-item"><small>الفرع المعين به</small><strong>${escapeHtml(storeName)}</strong></div><div class="employee-meta-item"><small>حالة الحساب</small><strong class="${user.isActive ? 'profile-active' : 'profile-inactive'}">${user.isActive ? 'نشط ومفعل' : 'موقوف'}</strong></div><div class="employee-meta-item"><small>حضور اليوم</small><strong style="color:${att?.isLate ? 'var(--warning-ink)' : (att ? 'var(--success-ink)' : 'var(--muted)')};">${attText}</strong></div><div class="employee-meta-item"><small>موعد بدء الشيفت</small><strong>${shiftLabel}</strong></div><div class="employee-meta-item"><small>تاريخ الانضمام</small><strong>${employeeDateLabel(user.createdAt, true)}</strong></div><div class="employee-meta-item"><small>مدة العمل في المتجر</small><strong>${employeeTenure(user.employmentStartDate)}</strong></div></div><form id="employee-profile-form" data-user-id="${user.id}" class="form-stack"><div class="form-grid"><label><span>رقم الهاتف</span><input name="phone" type="tel" maxlength="32" autocomplete="tel" value="${escapeHtml(user.phone ?? '')}" placeholder="لم يُسجل رقم هاتف"></label><label><span>تاريخ بدء العمل الفعلي</span><input name="employmentStartDate" type="date" required value="${escapeHtml(user.employmentStartDate ?? '')}"></label>${isEmp ? `<label><span>موعد بدء الشيفت</span><input name="shiftStartTime" type="time" value="${escapeHtml(user.shiftStartTime ?? '')}"></label><label><span>سماح التأخير (دقائق)</span><input name="lateGraceMinutes" type="number" min="0" max="180" value="${Number(user.lateGraceMinutes ?? 0)}"></label>${state.user?.id === user.id ? '' : '<label><span>كلمة مرور جديدة (اختياري)</span><input name="newPassword" type="password" minlength="12" maxlength="128" autocomplete="new-password" placeholder="اتركها فارغة لعدم التغيير"></label>'}` : ''}</div><div class="modal-actions" style="margin-top:var(--sp-8);"><button type="button" class="button button-secondary" data-close-employee>إغلاق</button>${isEmp ? '<button type="button" class="button button-secondary" id="employee-modal-att-btn">كشف الحضور الشهري</button>' : ''}<button type="submit" class="button button-primary">حفظ بيانات الموظف</button></div></form></div></section></div>`;
  root.querySelectorAll('[data-close-employee]').forEach((element) => element.addEventListener('click', (event) => {
    if (element === event.target || element.tagName === 'BUTTON') root.innerHTML = '';
  }));
  root.querySelector('#employee-modal-att-btn')?.addEventListener('click', () => {
    showAttendanceHistoryModal(user.id, user.fullName);
  });
  root.querySelector('#employee-profile-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('[type=submit]');
    const raw = Object.fromEntries(new FormData(form));
    const body = {
      phone: raw.phone || null,
      employmentStartDate: raw.employmentStartDate,
      ...(raw.shiftStartTime !== undefined ? { shiftStartTime: raw.shiftStartTime ? raw.shiftStartTime : null } : {}),
      ...(raw.lateGraceMinutes !== undefined ? { lateGraceMinutes: Number(raw.lateGraceMinutes || 0) } : {}),
      ...(raw.newPassword ? { newPassword: raw.newPassword } : {}),
    };
    button.disabled = true;
    try {
      const result = await api(`/api/users/${form.dataset.userId}`, { method: 'PATCH', body: JSON.stringify(body) });
      invalidateUsersDerivedCache();
      await loadData(state.data.selectedStoreId);
      root.innerHTML = '';
      render();
      toast(result.passwordReset ? 'تمت إعادة تعيين كلمة المرور وإلغاء جلسات الموظف' : 'تم حفظ بيانات الموظف بنجاح');
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  });
}

async function showAttendanceHistoryModal(userId, userName) {
  const root = getModalRoot();
  const PAGE_SIZE = 31;
  let activeMonth = currentLocalMonthStr();
  let statusFilter = 'ALL';
  let currentPage = 1;
  let didInitialMonthFallback = false;

  root.innerHTML = `<div class="modal-backdrop"><section class="modal-card attendance-modal-card" role="dialog" aria-modal="true" aria-labelledby="attendance-modal-title"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">كشف الحضور والانضباط الشهري</span><h2 id="attendance-modal-title">${escapeHtml(userName)}</h2></div><button type="button" class="modal-close" data-close-modal>×</button></div><div class="attendance-modal-body" id="attendance-history-content"><p style="text-align:center;color:var(--text-soft);padding:var(--sp-24);">جاري تحميل كشف الحضور...</p></div><div class="modal-actions" style="padding:var(--sp-12) var(--sp-20);"><button type="button" class="button button-secondary" data-close-modal>إغلاق</button></div></section></div>`;
  root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));

  const loadAndRender = async () => {
    const content = root.querySelector('#attendance-history-content');
    if (!content) return;
    try {
      let data = await api(`/api/attendance/history?userId=${encodeURIComponent(userId)}&month=${encodeURIComponent(activeMonth)}`);
      // If current month has no entries yet on initial open, switch cleanly to latest available month.
      if (!didInitialMonthFallback && (data.history ?? []).length === 0 && (data.availableMonths ?? []).length> 0) {
        didInitialMonthFallback = true;
        activeMonth = data.availableMonths[0];
        data = await api(`/api/attendance/history?userId=${encodeURIComponent(userId)}&month=${encodeURIComponent(activeMonth)}`);
      } else {
        didInitialMonthFallback = true;
      }

      const summary = data.summary ?? { totalDays: 0, onTimeDays: 0, lateDays: 0, totalLateMinutes: 0 };
      const allRows = data.history ?? [];
      const filteredRows = statusFilter === 'LATE'
        ? allRows.filter((r) => r.status === 'LATE')
        : (statusFilter === 'ON_TIME' ? allRows.filter((r) => r.status === 'ON_TIME') : allRows);

      const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
      if (currentPage> totalPages) currentPage = totalPages;
      const pageRows = filteredRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

      const monthChoices = [...new Set([currentLocalMonthStr(), ...(data.availableMonths ?? [])])].sort((a, b) => b.localeCompare(a));
      const monthOptionsHtml = `<option value="all" ${activeMonth === 'all' ? 'selected' : ''}>كل الأشهر</option>${monthChoices.map((m) => `<option value="${m}" ${activeMonth === m ? 'selected' : ''}>${escapeHtml(formatYearMonthAr(m))}</option>`).join('')}`;
      const scheduleText = data.shiftStartTime
        ? `موعد الشيفت: ${formatShiftTime12h(data.shiftStartTime)} (سماح ${data.lateGraceMinutes ?? 0} د)`
        : 'لم يُحدد موعد بدء الشيفت بعد';

      content.innerHTML = `
        <div class="att-schedule-bar ${data.shiftStartTime ? '' : 'att-schedule-bar-warn'}">
          <div>
            <span class="status-pill ${data.shiftStartTime ? 'status-complete' : 'status-low'}">${escapeHtml(scheduleText)}</span>
          </div>
          <form id="att-inline-schedule-form" class="att-inline-schedule-form">
            <input type="time" name="shiftStartTime" aria-label="موعد بدء الشيفت" value="${escapeHtml(data.shiftStartTime ?? '09:00')}" required>
            <input type="number" name="lateGraceMinutes" aria-label="سماح التأخير بالدقائق" min="0" max="180" value="${Number(data.lateGraceMinutes ?? 10)}" title="دقائق السماح">
            <button type="submit" class="button button-secondary button-sm">تحديث الموعد</button>
          </form>
        </div>

        ${data.isTruncated ? `<div class="callout-warning" style="margin-bottom:var(--sp-12);padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);background:var(--warning-tint);border:1px solid var(--warning);color:var(--warning-ink);font-size:var(--fs-13);">عرض آخر ${Number(data.loadedRecords ?? 2000)} سجل حضور من أصل ${Number(data.totalRecords ?? 0)} سجل.</div>` : ''}

        <div class="att-kpi-grid">
          <div class="att-kpi-box"><small>أيام الحضور</small><strong>${summary.totalDays} يوم</strong></div>
          <div class="att-kpi-box att-kpi-ok"><small>حضر في الموعد</small><strong>${summary.onTimeDays} يوم</strong></div>
          <div class="att-kpi-box ${summary.lateDays> 0 ? 'att-kpi-late' : ''}"><small>أيام التأخير</small><strong>${summary.lateDays} يوم</strong></div>
          <div class="att-kpi-box"><small>إجمالي التأخير</small><strong>${formatAttendanceMinutesAr(summary.totalLateMinutes)}</strong></div>
        </div>

        <div class="att-controls-bar">
          <label class="att-filter-field">
            <span>الشهر</span>
            <select id="att-month-select">${monthOptionsHtml}</select>
          </label>
          <div class="att-status-tabs" role="tablist" aria-label="تصفية حسب الانضباط">
            <button type="button" class="att-tab-btn ${statusFilter === 'ALL' ? 'is-active' : ''}" data-att-status="ALL">الكل (${allRows.length})</button>
            <button type="button" class="att-tab-btn ${statusFilter === 'LATE' ? 'is-active' : ''}" data-att-status="LATE">المتأخر (${summary.lateDays})</button>
            <button type="button" class="att-tab-btn ${statusFilter === 'ON_TIME' ? 'is-active' : ''}" data-att-status="ON_TIME">في الموعد (${summary.onTimeDays})</button>
          </div>
        </div>

        ${pageRows.length ? `
          <div class="table-scroll attendance-table-scroll">
            <table class="compact-table">
              <thead><tr><th>التاريخ</th><th>موعد الشيفت</th><th>أول حضور</th><th>الحالة</th></tr></thead>
              <tbody>
                ${pageRows.map((item) => {
                  const scheduledCell = item.shiftStartTime ? formatShiftTime12h(item.shiftStartTime) : '<span class="muted-cell">غير محدد</span>';
                  const arrivalCell = item.arrivalTime ? formatShiftTime12h(item.arrivalTime) : formatTimeInTz(item.createdAt);
                  const repeatNote = item.checkInCount> 1 ? ` <small class="att-repeat-hint">(${item.checkInCount} تسجيل)</small>` : '';
                  const statusBadge = item.status === 'LATE'
                    ? `<span class="status-pill status-danger" style="font-weight:var(--fw-semibold);">متأخر +${item.lateMinutes} د</span>`
                    : (item.status === 'ON_TIME'
                      ? `<span class="status-pill status-complete" style="font-weight:var(--fw-semibold);">في الموعد</span>`
                      : `<span class="status-pill">حاضر</span>`);
                  return `<tr><td><strong>${escapeHtml(formatLocalDayDateAr(item.date, item.createdAt))}</strong></td><td>${scheduledCell}</td><td><span class="sku-code">${arrivalCell}</span>${repeatNote}</td><td>${statusBadge}</td></tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
          ${totalPages> 1 ? `
            <div class="att-pagination-bar">
              <button type="button" class="button button-secondary button-sm" id="att-prev-page" ${currentPage <= 1 ? 'disabled' : ''}>السابق</button>
              <span>صفحة ${currentPage} من ${totalPages} (${filteredRows.length} يوم)</span>
              <button type="button" class="button button-secondary button-sm" id="att-next-page" ${currentPage>= totalPages ? 'disabled' : ''}>التالي</button>
            </div>
          ` : ''}
        ` : `<div class="empty-row" style="text-align:center;padding:var(--sp-24);">لا توجد أيام حضور مطابقة لهذا الفلتر.</div>`}
      `;

      content.querySelector('#att-month-select')?.addEventListener('change', (e) => {
        activeMonth = e.target.value;
        currentPage = 1;
        loadAndRender();
      });
      content.querySelectorAll('[data-att-status]').forEach((btn) => btn.addEventListener('click', () => {
        statusFilter = btn.dataset.attStatus;
        currentPage = 1;
        loadAndRender();
      }));
      content.querySelector('#att-prev-page')?.addEventListener('click', () => {
        if (currentPage> 1) { currentPage -= 1; loadAndRender(); }
      });
      content.querySelector('#att-next-page')?.addEventListener('click', () => {
        if (currentPage < totalPages) { currentPage += 1; loadAndRender(); }
      });
      content.querySelector('#att-inline-schedule-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const form = ev.currentTarget;
        const submitBtn = form.querySelector('[type=submit]');
        submitBtn.disabled = true;
        try {
          const fd = new FormData(form);
          await api(`/api/users/${encodeURIComponent(userId)}`, {
            method: 'PATCH',
            body: JSON.stringify({
              shiftStartTime: fd.get('shiftStartTime') || null,
              lateGraceMinutes: Number(fd.get('lateGraceMinutes') || 0),
            }),
          });
          invalidateUsersDerivedCache();
          await loadData(state.data.selectedStoreId);
          toast('تم تحديث موعد بدء الشيفت وإعادة احتساب التأخير');
          await loadAndRender();
        } catch (err) {
          toast(err.message, 'error');
          submitBtn.disabled = false;
        }
      });
    } catch (err) {
      content.innerHTML = `<div class="status-pill status-low" style="display:block;padding:var(--sp-12);">فشل تحميل السجل: ${escapeHtml(err.message)}</div>`;
    }
  };

  await loadAndRender();
}

function bindUsers() {
  const scheduleForm = document.querySelector('#shift-schedule-form');
  const scheduleTarget = document.querySelector('#schedule-target-select');
  const scheduleStartInput = document.querySelector('#schedule-start-input');
  const scheduleGraceInput = document.querySelector('#schedule-grace-input');
  scheduleTarget?.addEventListener('change', () => {
    if (scheduleTarget.value === '__ALL_STAFF__') return;
    const selected = (state.data.users ?? []).find((u) => u.id === scheduleTarget.value);
    if (selected) {
      if (scheduleStartInput && selected.shiftStartTime) scheduleStartInput.value = selected.shiftStartTime;
      if (scheduleGraceInput) scheduleGraceInput.value = String(selected.lateGraceMinutes ?? 0);
    }
  });
  scheduleForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = scheduleForm.querySelector('[type=submit]');
    const fd = new FormData(scheduleForm);
    const targetValue = String(fd.get('targetUserId') ?? '__ALL_STAFF__');
    const payload = {
      shiftStartTime: String(fd.get('shiftStartTime') ?? '').trim() || null,
      lateGraceMinutes: Number(fd.get('lateGraceMinutes') || 0),
      ...(targetValue !== '__ALL_STAFF__' ? { userIds: [targetValue] } : {}),
    };
    button.disabled = true;
    try {
      const res = await api('/api/users/shift-schedule', { method: 'PATCH', body: JSON.stringify(payload) });
      invalidateUsersDerivedCache();
      await loadData(state.data.selectedStoreId);
      render();
      toast(`تم حفظ موعد بدء الشيفت لعدد ${res.updatedCount} موظف`);
    } catch (error) {
      toast(error.message, 'error');
      button.disabled = false;
    }
  });
  document.querySelector('#clear-shift-schedule-btn')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    const targetValue = String(scheduleTarget?.value ?? '__ALL_STAFF__');
    btn.disabled = true;
    try {
      await api('/api/users/shift-schedule', {
        method: 'PATCH',
        body: JSON.stringify({
          shiftStartTime: null,
          lateGraceMinutes: 0,
          ...(targetValue !== '__ALL_STAFF__' ? { userIds: [targetValue] } : {}),
        }),
      });
      invalidateUsersDerivedCache();
      await loadData(state.data.selectedStoreId);
      render();
      toast('تم إلغاء تحديد موعد بدء الشيفت');
    } catch (error) {
      toast(error.message, 'error');
      btn.disabled = false;
    }
  });

  document.querySelector('#users-search-input')?.addEventListener('input', (event) => {
    const q = event.target.value.trim().toLowerCase();
    document.querySelectorAll('[data-user-search-row]').forEach((tr) => {
      tr.hidden = q ? !tr.dataset.userSearchRow.includes(q) : false;
    });
  });

  const form = document.querySelector('#user-create-form');
  const role = form?.elements.namedItem('role');
  const store = form?.elements.namedItem('storeId');
  const updateStoreRequirement = () => { if (store) store.required = role?.value === 'CASHIER'; };
  role?.addEventListener('change', updateStoreRequirement);
  updateStoreRequirement();
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('[type=submit]');
    const raw = Object.fromEntries(new FormData(form));
    const body = {
      username: raw.username,
      password: raw.password,
      fullName: raw.fullName,
      phone: raw.phone || undefined,
      employmentStartDate: raw.employmentStartDate,
      role: raw.role,
      ...(raw.storeId ? { storeId: raw.storeId } : {}),
      ...(raw.shiftStartTime ? { shiftStartTime: raw.shiftStartTime } : {}),
      lateGraceMinutes: Number(raw.lateGraceMinutes || 0),
    };
    button.disabled = true;
    try {
      await api('/api/users', { method: 'POST', body: JSON.stringify(body) });
      invalidateUsersDerivedCache();
      await loadData(state.data.selectedStoreId);
      render();
      toast('تم إنشاء حساب المستخدم');
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  });
  document.querySelectorAll('[data-user-details]').forEach((button) => button.addEventListener('click', () => {
    const user = (state.data.users ?? []).find((item) => item.id === button.dataset.userDetails);
    if (user) showEmployeeDetails(user);
  }));
  document.querySelectorAll('.view-attendance-btn').forEach((button) => button.addEventListener('click', () => {
    showAttendanceHistoryModal(button.dataset.userId, button.dataset.userName);
  }));
  document.querySelectorAll('.user-update-form').forEach((userForm) => userForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const target = event.currentTarget;
    const button = target.querySelector('[type=submit]');
    const data = Object.fromEntries(new FormData(target));
    data.isActive = target.elements.namedItem('isActive').checked;
    data.storeId = data.storeId || null;
    button.disabled = true;
    try {
      await api(`/api/users/${target.dataset.userId}`, { method: 'PATCH', body: JSON.stringify(data) });
      invalidateUsersDerivedCache();
      await loadData(state.data.selectedStoreId);
      render();
      toast('تم تحديث صلاحيات المستخدم');
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  }));
}

function showChangePasswordModal() {
  const root = getModalRoot();
  root.innerHTML = `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="password-modal-title"><div class="modal-heading"><div><h2 id="password-modal-title">تغيير كلمة المرور</h2></div><button type="button" class="modal-close" data-close-password>×</button></div><form id="account-password-form" class="form-stack"><label>كلمة المرور الحالية<input name="currentPassword" type="password" autocomplete="current-password" required></label><label>كلمة المرور الجديدة<input name="newPassword" type="password" minlength="12" maxlength="128" autocomplete="new-password" required></label><label>تأكيد كلمة المرور<input name="confirmPassword" type="password" minlength="12" maxlength="128" autocomplete="new-password" required></label><div class="modal-actions"><button type="button" class="button button-secondary" data-close-password>إلغاء</button><button type="submit" class="button button-primary">حفظ كلمة المرور</button></div></form></section></div>`;
  const clearAndClose = () => {
    root.querySelectorAll('input[type="password"]').forEach((i) => { i.value = ''; });
    root.innerHTML = '';
  };
  root.querySelectorAll('[data-close-password]').forEach((button) => button.addEventListener('click', clearAndClose));
  root.querySelector('#account-password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget, data = Object.fromEntries(new FormData(form));
    if (data.newPassword !== data.confirmPassword) { toast('كلمتا المرور غير متطابقتين', 'error'); return; }
    const button = form.querySelector('[type=submit]'); button.disabled = true;
    try {
      await api('/api/account/password', { method: 'POST', body: JSON.stringify({ currentPassword: data.currentPassword, newPassword: data.newPassword }) });
      form.querySelectorAll('input[type="password"]').forEach((i) => { i.value = ''; });
      state.user = null; state.data = null; state.cart = []; root.innerHTML = ''; render();
      toast('تغيرت كلمة المرور. سجل الدخول بالكلمة الجديدة.');
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  });
}

function dashboardView() {
  const data = state.data;
  const sales = data.sales.slice(0, 8);
  const maxRevenue = data.sales.slice(0, 7).reduce((max, sale) => {
    const val = BigInt((sale.netTotal ?? sale.total).amount);
    return val> max ? val : max;
  }, 1n);
  const safety = data.capabilities?.canManageBackups ? data.backupSafety : null;
  const safetyBanner = safety?.startupRecoveryInfo?.recovered
    ? `<div class="safety-alert-banner safety-alert-recovered">
        <div class="safety-alert-copy">
          <strong>تم استرداد البيانات تلقائيًا عند التشغيل</strong>
          <span>أصلح النظام قاعدة البيانات من النسخة السليمة (${escapeHtml(safety.startupRecoveryInfo.restoredFrom || 'اليومية')}).</span>
        </div>
        <button type="button" class="button button-secondary button-sm" data-page="backups">مراجعة الأمان</button>
      </div>`
    : (safety && (safety.lastMirrorStatus === 'DISCONNECTED' || safety.lastMirrorStatus === 'ERROR')
      ? `<div class="safety-alert-banner safety-alert-warn">
          <div class="safety-alert-copy">
            <strong>النسخة الخارجية غير متصلة</strong>
            <span>المجلد الخارجي (${escapeHtml(safety.mirrorPath || 'الخارجي')}) غير متصل حاليًا.</span>
          </div>
          <button type="button" class="button button-primary button-sm" data-page="backups">إعداد النسخ الخارجي</button>
        </div>`
      : '');
  return `<div class="welcome-row"><div><div class="welcome-date">${formatDateInTz(new Date(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div><p class="page-lead">متابعة مبيعات اليوم والمخزون والفواتير الأخيرة.</p></div><button class="button button-primary" data-page="pos">${icon('plus', 18)} بيع جديد</button></div>${safetyBanner}<div class="metric-grid"><article class="metric-card"><div class="metric-head"><span>مبيعات اليوم</span></div><strong><bdi>${money(data.summary.todayRevenue ?? { amount: '0', currency: data.company.currency, decimals: currencyDecimals(data.company.currency) })}</bdi></strong><div class="metric-foot"><span class="metric-muted">${data.summary.todaySalesCount ?? 0} فاتورة</span><span class="metric-period">اليوم (بتوقيت المتجر)</span></div></article><article class="metric-card"><div class="metric-head"><span>عدد الفواتير</span></div><strong><bdi>${data.summary.todaySalesCount ?? 0}</bdi></strong><div class="metric-foot"><span class="metric-muted">الفواتير المكتملة</span><span class="metric-positive">اليوم</span></div></article><article class="metric-card"><div class="metric-head"><span>أصناف الكتالوج</span></div><strong><bdi>${data.summary.productCount}</bdi></strong><div class="metric-foot"><span class="metric-muted">موديل مسجل</span><span class="metric-period">الفرع الحالي</span></div></article><article class="metric-card"><div class="metric-head"><span>نواقص المخزون</span></div><strong><bdi>${data.summary.lowStockCount}</bdi></strong><div class="metric-foot"><span class="metric-muted">عند حد الطلب</span><button class="text-action" data-page="inventory">فتح المخزون</button></div></article></div><div class="dashboard-grid"><section class="panel sales-panel"><div class="panel-heading"><div><h3>حركة المبيعات</h3><p>آخر 7 فواتير مسجلة</p></div><button class="text-action" data-page="sales">عرض المبيعات</button></div>${data.sales.length ? `<div class="sales-chart">${data.sales.slice(0, 7).reverse().map((sale, index) => { const displayTotal = sale.netTotal ?? sale.total; const pct = maxRevenue> 0n ? Number((BigInt(displayTotal.amount) * 100n) / maxRevenue) : 0; return `<div class="chart-column"><span class="bar-tooltip"><bdi>${money(displayTotal)}</bdi></span><div class="chart-bar ${index === 6 ? 'bar-highlight' : ''}" style="height:${Math.max(12, pct)}%"></div><span class="chart-label">${formatTimeInTz(sale.createdAt)}</span></div>`; }).join('')}</div>` : `<div class="state-block"><strong>لا توجد مبيعات اليوم بعد</strong><p>تظهر حركة الفواتير فور تسجيل أول عملية بيع.</p><button class="button button-primary button-sm" data-page="pos">بدء البيع</button></div>`}</section><section class="panel stock-panel"><div class="panel-heading"><div><h3>نواقص تحتاج طلب</h3><p>الأصناف الواصلة لحد إعادة الطلب</p></div><button class="text-action" data-page="inventory">عرض المخزون</button></div>${data.lowStock.length ? `<div class="stock-list">${data.lowStock.slice(0, 5).map((item) => `<div class="stock-row"><div class="stock-copy"><strong>${escapeHtml(item.productName)}</strong><small>${item.lowVariantCount} مقاس عند حد الطلب</small></div><span class="stock-count"><bdi>${item.quantity}</bdi> قطعة</span></div>`).join('')}</div>` : `<div class="state-block"><strong>لا توجد نواقص حالية</strong><p>كل الأصناف المتاحة فوق حد إعادة الطلب.</p><button class="text-action" data-page="inventory">مراجعة المخزون</button></div>`}</section></div><section class="panel recent-panel"><div class="panel-heading"><div><h3>آخر الفواتير</h3></div><button class="text-action" data-page="sales">عرض السجل الكامل</button></div>${sales.length ? salesTable(sales) : `<div class="state-block"><strong>لا توجد فواتير مسجلة</strong><p>سجّل أول فاتورة من نقطة البيع لمتابعة المبيعات والمرتجعات.</p><button class="button button-primary button-sm" data-page="pos">بيع جديد</button></div>`}</section>`;
}

function salesTable(sales) {
  const canViewCogs = Boolean(state.data?.capabilities?.canViewCogs);
  return `
    <div class="sales-table-scroll-container">
      <table class="sales-table">
        <thead>
          <tr>
            <th>رقم الفاتورة</th>
            <th>التاريخ</th>
            <th class="col-secondary">الكاشير</th>
            <th class="num">الأصناف</th>
            <th class="col-secondary">الدفع</th>
            <th class="table-total" title="صافي الفاتورة بعد خصم المرتجعات المسجلة حتى نهاية الفترة المحددة">صافي الفاتورة (حتى آخر الفترة)</th>
            ${canViewCogs ? '<th class="table-total col-secondary">التكلفة</th><th class="table-total">المكسب</th>' : ''}
            <th>الحالة</th>
            <th class="u-end">الإجراءات</th>
          </tr>
        </thead>
        <tbody>
          ${(sales ?? []).map((sale) => {
            const dateStr = formatDateInTz(sale.createdAt, { day: 'numeric', month: 'short', year: 'numeric' });
            const timeStr = formatTimeInTz(sale.createdAt, { hour: '2-digit', minute: '2-digit' });
            const totalItems = (sale.items ?? []).reduce((sum, item) => sum + Number(item.quantity || 0), 0);
            const returnedQty = Number(sale.returnedQuantity ?? 0);
            const netQty = Number(sale.netQuantity ?? Math.max(0, totalItems - returnedQty));
            const returnStatus = sale.returnStatus ?? (returnedQty>= totalItems && totalItems> 0 ? 'FULL' : returnedQty> 0 ? 'PARTIAL' : 'NONE');
            const displayTotal = sale.netTotal ?? sale.total;
            const origTotal = sale.originalTotal ?? sale.total;
            const returnedAmt = sale.returnedAmount;
            const hasReturn = returnStatus !== 'NONE' && returnedAmt && BigInt(returnedAmt.amount || '0')> 0n;
            const canReturn = (state.data.capabilities.canRefund || state.data.capabilities.canReturnSale) && (sale.items ?? []).some((item) => BigInt(item.returnableQuantity ?? '0')> 0n);

            const paymentPills = (sale.payments ?? []).map((payment) => {
              const method = payment.method;
              const cls = method === 'CASH' ? 'payment-pill-cash' : method === 'CARD' ? 'payment-pill-card' : method === 'MOBILE' ? 'payment-pill-mobile' : 'payment-pill-other';
              return `<span class="payment-pill ${cls}">${methodLabel(method)}</span>`;
            }).join(' ');

            const statusBadge = returnStatus === 'FULL'
              ? '<span class="status-pill status-low">مرتجع بالكامل</span>'
              : returnStatus === 'PARTIAL'
                ? '<span class="status-pill status-partial">مرتجع جزئي</span>'
                : '<span class="status-pill status-complete">مكتملة</span>';

            return `
              <tr>
                <td>
                  <button type="button" class="invoice-id-btn invoice-open" data-sale-open="${sale.id}">
                    <bdi>#${escapeHtml(sale.saleNumber)}</bdi>
                  </button>
                </td>
                <td>
                  <span>${dateStr} · <bdi>${timeStr}</bdi></span>
                </td>
                <td class="col-secondary">
                  <span class="sales-cashier-pill">${escapeHtml(sale.cashierName || 'كاشير')}</span>
                </td>
                <td class="num">
                  <bdi>${hasReturn ? `${netQty}/${totalItems}` : `${totalItems}`}</bdi>
                </td>
                <td class="col-secondary">
                  <div class="u-flex-wrap">
                    ${paymentPills}
                  </div>
                </td>
                <td class="table-total">
                  ${hasReturn ? `
                    <div class="sale-net-stack">
                      <strong class="table-total"><bdi>${money(displayTotal)}</bdi></strong>
                      <small class="sale-return-sub"><span class="line-through-muted"><bdi dir="ltr">${money(origTotal)}</bdi></span> · مرتجع <bdi dir="ltr">-${money(returnedAmt)}</bdi></small>
                      ${BigInt(sale.laterReturnedAmount?.amount ?? '0') > 0n ? `<small class="sale-return-sub" style="color:var(--warning-ink);">مرتجع لاحق بعد الفترة: <bdi dir="ltr">-${money(sale.laterReturnedAmount)}</bdi></small>` : ''}
                    </div>
                  ` : `
                    <strong class="table-total"><bdi>${money(displayTotal)}</bdi></strong>
                    ${BigInt(sale.laterReturnedAmount?.amount ?? '0') > 0n ? `<small class="sale-return-sub" style="display:block;color:var(--warning-ink);">مرتجع لاحق بعد الفترة: <bdi dir="ltr">-${money(sale.laterReturnedAmount)}</bdi></small>` : ''}
                  `}
                </td>
                ${canViewCogs ? `
                  <td class="table-total col-secondary"><bdi>${sale.cogs ? money(sale.cogs) : '—'}</bdi></td>
                  <td class="table-total">${sale.grossProfit ? `<strong class="${BigInt(sale.grossProfit.amount)>= 0n ? 'text-green' : 'text-rose'}"><bdi>${money(sale.grossProfit)}</bdi></strong>` : '—'}</td>
                ` : ''}
                <td>${statusBadge}</td>
                <td class="u-end">
                  <div class="table-actions-inline">
                    <button type="button" class="button button-secondary button-sm invoice-open" data-sale-open="${sale.id}">
                      عرض
                    </button>
                    ${canReturn ? `
                      <button type="button" class="button button-secondary button-sm start-return text-rose" data-sale="${sale.id}">
                        إرجاع
                      </button>
                    ` : ''}
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function methodLabel(method) {
  return ({ CASH: 'نقدي', CARD: 'بطاقة', MOBILE: 'محفظة', OTHER: 'أخرى', MIXED: 'دفع مجزأ', CASH_DRAWER: 'الدرج النقدي', CASH_SAFE: 'الخزينة', BANK_TRANSFER: 'تحويل بنكي', ELECTRONIC: 'تحويل بنكي / إلكتروني' })[method] ?? method;
}

const COLOR_OPTION_NAMES = new Set(['color', 'colour', 'لون', 'اللون', 'الالوان', 'الألوان']);
const SIZE_OPTION_NAMES = new Set(['size', 'مقاس', 'المقاس', 'المقاسات']);
const COLOR_CODE_MAP = new Map([
  ['أسود', 'BLK'], ['اسود', 'BLK'], ['black', 'BLK'],
  ['أبيض', 'WHT'], ['ابيض', 'WHT'], ['white', 'WHT'],
  ['كحلي', 'NVY'], ['كحلى', 'NVY'], ['navy', 'NVY'],
  ['بيج', 'BGE'], ['beige', 'BGE'],
  ['رمادي', 'GRY'], ['رمادى', 'GRY'], ['رصاصي', 'GRY'], ['gray', 'GRY'], ['grey', 'GRY'],
  ['بني', 'BRN'], ['بنى', 'BRN'], ['brown', 'BRN'],
  ['هافان', 'HVN'], ['tan', 'HVN'],
  ['زيتي', 'OLV'], ['زيتى', 'OLV'], ['olive', 'OLV'],
  ['جملي', 'CML'], ['جملى', 'CML'], ['camel', 'CML'],
  ['نبيتي', 'MRN'], ['نبيتى', 'MRN'], ['عنابي', 'MRN'], ['maroon', 'MRN'], ['burgundy', 'MRN'],
  ['أحمر', 'RED'], ['احمر', 'RED'], ['red', 'RED'],
  ['أزرق', 'BLU'], ['ازرق', 'BLU'], ['لبني', 'BLU'], ['blue', 'BLU'],
  ['أخضر', 'GRN'], ['اخضر', 'GRN'], ['green', 'GRN'],
  ['وردي', 'PNK'], ['بمبي', 'PNK'], ['بينك', 'PNK'], ['pink', 'PNK'],
  ['أصفر', 'YLW'], ['اصفر', 'YLW'], ['مسطردة', 'YLW'], ['yellow', 'YLW'],
  ['برتقالي', 'ORG'], ['اورنج', 'ORG'], ['orange', 'ORG'],
  ['بنفسجي', 'PRP'], ['موف', 'PRP'], ['purple', 'PRP'],
  ['ذهبي', 'GLD'], ['ذهبى', 'GLD'], ['gold', 'GLD'],
  ['فضي', 'SLV'], ['فضى', 'SLV'], ['سيلفر', 'SLV'], ['silver', 'SLV'],
  ['كافيه', 'CAF'], ['نسكافيه', 'CAF'], ['coffee', 'CAF'],
  ['طوبي', 'BRK'], ['طوبى', 'BRK'],
  ['منت', 'MNT'], ['مينت', 'MNT'], ['mint', 'MNT'],
  ['أوف وايت', 'OFW'], ['اوف وايت', 'OFW'], ['سكري', 'OFW'], ['كريمي', 'OFW'],
]);

function attributeValueToSkuCode(val, fallbackIdx = 1) {
  const raw = String(val ?? '').trim();
  if (!raw) return `V${fallbackIdx}`;
  const lower = raw.toLowerCase();
  if (COLOR_CODE_MAP.has(lower)) return COLOR_CODE_MAP.get(lower);
  const ascii = raw.replace(/[^A-Za-z0-9.]/g, '').toUpperCase();
  if (ascii.length>= 1) return ascii.slice(0, 6);
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) hash = ((hash * 31) + raw.charCodeAt(i)) % 900;
  return `C${String(100 + hash)}`;
}

function buildSemanticVariantSku(baseSku, attributes, index, usedSkus) {
  const cleanBase = (String(baseSku || 'ITEM').trim().toUpperCase().replace(/\s+/g, '-') || 'ITEM').slice(0, 38);
  const values = Object.values(attributes ?? {}).map((v, i) => attributeValueToSkuCode(v, i + 1)).filter(Boolean);
  const core = values.length ? `${cleanBase}-${values.join('-')}` : `${cleanBase}-${String(index + 1).padStart(2, '0')}`;
  let candidate = core.slice(0, 60);
  let counter = 2;
  while (usedSkus.has(candidate.toLowerCase())) {
    candidate = `${core.slice(0, 56)}-${counter++}`;
  }
  return candidate;
}

function generateEan13Barcode(seedText, seqIndex = 1, usedBarcodes = new Set()) {
  let hash = 2166136261;
  const input = `${seedText}:${seqIndex}`;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let attempt = Math.abs(hash);
  while (true) {
    const body9 = String((attempt % 900000000) + 100000000).slice(0, 9);
    const digits12 = `200${body9}`;
    let sum = 0;
    for (let i = 0; i < 12; i += 1) sum += Number(digits12[i]) * (i % 2 === 0 ? 1 : 3);
    const check = (10 - (sum % 10)) % 10;
    const ean13 = `${digits12}${check}`;
    if (!usedBarcodes.has(ean13)) {
      usedBarcodes.add(ean13);
      return ean13;
    }
    attempt += 7919;
  }
}

function renderBarcodeSvg(codeText) {
  const sanitized = String(codeText || '').trim().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64);
  const text = sanitized || '000000000000';
  const bars = ['11010010000'];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    const p1 = ((ch * 7 + i * 3) % 3) + 1;
    const s1 = ((ch * 3 + i) % 2) + 1;
    const p2 = ((ch * 5 + i * 2) % 3) + 1;
    const s2 = ((ch + i) % 2) + 1;
    const p3 = Math.max(1, 11 - (p1 + s1 + p2 + s2 + 2));
    bars.push(`${'1'.repeat(p1)}${'0'.repeat(s1)}${'1'.repeat(p2)}${'0'.repeat(s2)}${'1'.repeat(p3)}0`);
  }
  bars.push('1100011101011');
  const bitString = bars.join('');
  let rects = '';
  let x = 0;
  for (let i = 0; i < bitString.length; i += 1) {
    if (bitString[i] === '1') rects += `<rect x="${x}" y="0" width="1.4" height="34" fill="currentColor"/>`;
    x += 1.4;
  }
  return `<svg class="barcode-svg" viewBox="0 0 ${Math.ceil(x)} 36" preserveAspectRatio="none" aria-hidden="true">${rects}</svg>`;
}

function computeSerieWeight(sizes, sizeValue, mode = 'standard') {
  if (mode !== 'standard' || sizes.length < 3) return 1;
  const idx = sizes.indexOf(sizeValue);
  if (idx < 0) return 1;
  const midStart = Math.floor((sizes.length - 1) / 3);
  const midEnd = Math.ceil(((sizes.length - 1) * 2) / 3);
  return idx>= midStart && idx <= midEnd ? 2 : 1;
}

function extractProductMatrix(product) {
  const activeVariants = (product.variants ?? []).filter((variant) => variant.isActive);
  const options = product.options ?? [];
  let colorOption = options.find((opt) => COLOR_OPTION_NAMES.has(String(opt.name ?? '').trim().toLowerCase()) || COLOR_OPTION_NAMES.has(String(opt.key ?? '').trim().toLowerCase()));
  let sizeOption = options.find((opt) => SIZE_OPTION_NAMES.has(String(opt.name ?? '').trim().toLowerCase()) || SIZE_OPTION_NAMES.has(String(opt.key ?? '').trim().toLowerCase()));
  if (!colorOption && !sizeOption && options.length>= 2) {
    colorOption = options[0];
    sizeOption = options[1];
  } else if (!colorOption && !sizeOption && options.length === 1) {
    const firstVals = options[0].values ?? [];
    const looksLikeSize = firstVals.every((v) => /^(?:\d{2}|[xXsSmMlL]{1,4}|\d{1,2}\.\d)$/.test(String(v).trim()));
    if (looksLikeSize) sizeOption = options[0];
    else colorOption = options[0];
  }
  const colors = [];
  const sizes = [];
  const addUnique = (list, val) => { if (val && !list.includes(val)) list.push(val); };
  if (colorOption) for (const v of colorOption.values ?? []) addUnique(colors, String(v).trim());
  if (sizeOption) for (const v of sizeOption.values ?? []) addUnique(sizes, String(v).trim());
  for (const variant of activeVariants) {
    const attrs = variant.attributes ?? {};
    const cVal = colorOption ? attrs[colorOption.key] ?? attrs[colorOption.name] : null;
    const sVal = sizeOption ? attrs[sizeOption.key] ?? attrs[sizeOption.name] : null;
    if (cVal) addUnique(colors, String(cVal).trim());
    if (sVal) addUnique(sizes, String(sVal).trim());
  }
  const hasAttributes = activeVariants.some((v) => Object.keys(v.attributes ?? {}).length> 0);
  const isMatrix = hasAttributes && (colors.length> 0 || sizes.length> 0);
  const effectiveColors = colors.length ? colors : ['الأساسي'];
  const effectiveSizes = sizes.length ? sizes : ['موحد'];
  const matrixMap = new Map();
  for (const variant of activeVariants) {
    const attrs = variant.attributes ?? {};
    const cVal = colorOption ? (attrs[colorOption.key] ?? attrs[colorOption.name] ?? 'الأساسي') : 'الأساسي';
    const sVal = sizeOption ? (attrs[sizeOption.key] ?? attrs[sizeOption.name] ?? 'موحد') : 'موحد';
    matrixMap.set(`${String(cVal).trim()}:::${String(sVal).trim()}`, variant);
  }
  const sizeRangeLabel = sizes.length> 2 ? `مقاس ${sizes[0]}–${sizes[sizes.length - 1]} (${sizes.length})` : sizes.length ? `مقاس ${sizes.join(' · ')}` : '';
  const colorSummaryLabel = colors.length ? `${colors.slice(0, 4).join(' · ')}${colors.length> 4 ? ` +${colors.length - 4}` : ''}` : '';
  return {
    activeVariants,
    colorOption,
    sizeOption,
    colors: effectiveColors,
    rawColors: colors,
    sizes: effectiveSizes,
    rawSizes: sizes,
    isMatrix,
    matrixMap,
    sizeRangeLabel,
    colorSummaryLabel,
  };
}

function computeProductActualWac(variants) {
  const list = (variants ?? []).filter((v) => v?.isActive !== false && v.wac);
  if (!list.length) return null;
  const weight = list.reduce((sum, v) => sum + (BigInt(v.quantity ?? 0)> 0n ? BigInt(v.quantity) : 0n), 0n);
  if (weight> 0n) {
    const weighted = list.reduce((sum, v) => {
      const q = BigInt(v.quantity ?? 0);
      return q> 0n ? sum + q * BigInt(v.wac.amount) : sum;
    }, 0n) / weight;
    return { ...list[0].wac, amount: weighted.toString() };
  }
  const nonZero = list.find((v) => BigInt(v.wac.amount)> 0n);
  return nonZero ? nonZero.wac : null;
}

function summarizeProductPricing(product) {
  const activeVariants = (product?.variants ?? []).filter((v) => v?.isActive !== false);
  if (!activeVariants.length) {
    return { activeVariants, allUnpriced: true, samePrice: true, singlePrice: null, labelText: 'لم يُسعّر بعد', badgeHtml: '<span class="status-pill" style="background:var(--amber-soft);color:var(--amber);">بانتظار التسعير</span>' };
  }
  const priced = activeVariants.filter((v) => BigInt(v.price?.amount ?? 0)> 0n);
  if (!priced.length) {
    return { activeVariants, allUnpriced: true, samePrice: true, singlePrice: activeVariants[0].price, labelText: 'لم يُسعّر بعد', badgeHtml: '<span class="status-pill" style="background:var(--amber-soft);color:var(--amber);">بانتظار التسعير</span>' };
  }
  const uniqueAmounts = new Set(priced.map((v) => String(v.price.amount)));
  const samePrice = uniqueAmounts.size === 1 && priced.length === activeVariants.length;
  const minVar = priced.reduce((m, v) => (BigInt(v.price.amount) < BigInt(m.price.amount) ? v : m), priced[0]);
  const maxVar = priced.reduce((m, v) => (BigInt(v.price.amount)> BigInt(m.price.amount) ? v : m), priced[0]);
  const labelText = uniqueAmounts.size === 1 ? money(minVar.price) : `${money(minVar.price)} – ${money(maxVar.price)}`;
  return {
    activeVariants,
    allUnpriced: false,
    samePrice,
    singlePrice: minVar.price,
    labelText,
    badgeHtml: priced.length < activeVariants.length
      ? `${escapeHtml(labelText)} <small style="color:var(--amber);display:block;font-size:var(--fs-12);">بعض المقاسات بانتظار التسعير</small>`
      : escapeHtml(labelText),
  };
}

function inventoryView() {
  const data = state.data;
  const currency = data.company.currency;
  const decimals = currencyDecimals(currency);

  const catalogProducts = data.products.filter((product) => product.itemKind === 'PRODUCT' && product.isActive);
  let totalStockUnits = 0n;
  let totalStockCostMinor = 0n;
  let totalStockRetailMinor = 0n;
  let lowStockModelsCount = 0;
  let inStockModelsCount = 0;
  for (const p of catalogProducts) {
    const activeVariants = p.variants.filter((item) => item.isActive);
    let modelHasStock = false;
    let modelHasLow = false;
    for (const v of activeVariants) {
      const q = BigInt(v.quantity);
      const rp = BigInt(v.reorderPoint ?? 0);
      if (q <= rp) modelHasLow = true;
      if (q> 0n) {
        modelHasStock = true;
        totalStockUnits += q;
        if (v.wac) totalStockCostMinor += q * BigInt(v.wac.amount);
        totalStockRetailMinor += q * BigInt(v.price?.amount ?? v.retailPrice?.amount ?? 0);
      }
    }
    if (modelHasLow) lowStockModelsCount += 1;
    if (modelHasStock) inStockModelsCount += 1;
  }
  if (data.capabilities.canViewCogs && data.inventoryBookValue) {
    totalStockCostMinor = BigInt(data.inventoryBookValue.amount);
  }
  const expectedStockProfitMinor = totalStockRetailMinor - totalStockCostMinor;
  const isNegativeExpectedProfit = expectedStockProfitMinor < 0n;
  const expectedProfitClass = isNegativeExpectedProfit ? 'text-rose' : 'text-green';

  const items = data.products.filter((product) => product.itemKind === 'PRODUCT').map((product) => {
    const matrix = extractProductMatrix(product);
    const variants = matrix.activeVariants;
    const quantity = variants.reduce((sum, variant) => sum + BigInt(variant.quantity), 0n);
    const reorderPoint = variants.reduce((sum, variant) => sum + BigInt(variant.reorderPoint), 0n);
    const hasLowVariant = variants.some((variant) => BigInt(variant.quantity) <= BigInt(variant.reorderPoint));
    const cost = variants.length && variants.every((variant) => variant.wac) ? (() => {
      const weight = variants.reduce((sum, variant) => sum + (BigInt(variant.quantity)> 0n ? BigInt(variant.quantity) : 0n), 0n);
      if (weight <= 0n) return variants[0]?.wac ?? null;
      const amount = variants.reduce((sum, variant) => {
        const q = BigInt(variant.quantity);
        return q> 0n ? sum + q * BigInt(variant.wac.amount) : sum;
      }, 0n) / weight;
      return { ...variants[0].wac, amount: amount.toString() };
    })() : null;
    const unitRetail = (() => {
      const priced = variants.filter((variant) => variant.price ?? variant.retailPrice);
      if (!priced.length) return null;
      const weight = priced.reduce((sum, variant) => sum + (BigInt(variant.quantity)> 0n ? BigInt(variant.quantity) : 0n), 0n);
      const firstPrice = priced[0].price ?? priced[0].retailPrice;
      if (weight <= 0n) return firstPrice;
      const amount = priced.reduce((sum, variant) => {
        const q = BigInt(variant.quantity);
        const p = variant.price ?? variant.retailPrice;
        return q> 0n ? sum + q * BigInt(p.amount) : sum;
      }, 0n) / weight;
      return { ...firstPrice, amount: amount.toString() };
    })();
    return { ...product, matrix, variants, quantity, reorderPoint, hasLowVariant, cost, unitRetail };
  }).filter((product) => product.isActive && (!state.query.trim() || `${product.name} ${product.sku} ${product.brand ?? ''} ${product.variants.map((variant) => `${variant.sku} ${Object.values(variant.attributes ?? {}).join(' ')}`).join(' ')}`.toLowerCase().includes(state.query.trim().toLowerCase())));

  const isCashier = Boolean(data.capabilities.cashierMode);
  const summaryCardsHtml = isCashier ? `
    <div class="inventory-summary-card">
      <div>
        <small class="inv-card-label">إجمالي البضاعة بالمخزن</small>
        <strong class="inv-card-value">${totalStockUnits} قطعة</strong>
        <span class="inv-card-sub">${catalogProducts.length} موديل مسجل</span>
      </div>
    </div>
    <div class="inventory-summary-card">
      <div>
        <small class="inv-card-label">موديلات متوفرة</small>
        <strong class="inv-card-value text-green">${inStockModelsCount} موديل</strong>
        <span class="inv-card-sub">متاح للبيع حالياً</span>
      </div>
    </div>
    <div class="inventory-summary-card">
      <div>
        <small class="inv-card-label">مقاسات تحتاج طلب</small>
        <strong class="inv-card-value ${lowStockModelsCount> 0 ? 'text-amber' : 'text-green'}">${lowStockModelsCount} موديل</strong>
        <span class="inv-card-sub">وصلت لحد إعادة الطلب</span>
      </div>
    </div>` : `
    <div class="inventory-summary-card">
      <div>
        <small class="inv-card-label">إجمالي البضاعة بالمخزن</small>
        <strong class="inv-card-value"><bdi>${totalStockUnits}</bdi> قطعة</strong>
        <span class="inv-card-sub">${catalogProducts.length} موديل مسجل</span>
      </div>
    </div>
    <div class="inventory-summary-card">
      <div>
        <small class="inv-card-label">سعر التكلفة الفعلي (رأس المال)</small>
        <strong class="inv-card-value table-total"><bdi>${money({ amount: totalStockCostMinor.toString(), currency, decimals })}</bdi></strong>
        <span class="inv-card-sub">بسعر الشراء الفعلي</span>
      </div>
    </div>
    <div class="inventory-summary-card">
      <div>
        <small class="inv-card-label">القيمة البيعية للبضاعة</small>
        <strong class="inv-card-value table-total text-purple"><bdi>${money({ amount: totalStockRetailMinor.toString(), currency, decimals })}</bdi></strong>
        <span class="inv-card-sub">إجمالي سعر البيع للقطع</span>
      </div>
    </div>
    <div class="inventory-summary-card">
      <div>
        <small class="inv-card-label">المكسب والربح المتوقع منها</small>
        <strong class="inv-card-value table-total ${expectedProfitClass}"><bdi>${money({ amount: expectedStockProfitMinor.toString(), currency, decimals })}</bdi></strong>
        <span class="inv-card-sub">${isNegativeExpectedProfit ? 'عجز متوقع مقارنة بالتكلفة' : 'هامش ربح تقريبي عند البيع'}</span>
      </div>
    </div>`;

  return `<div class="page-heading-row"><div><p class="page-lead">${isCashier ? 'متابعة أرصدة المخزون والمقاسات والأسعار المتاحة للبيع.' : 'متابعة وجرد أرصدة المخزون وتقييم رأس المال والأرباح المتوقعة.'}</p></div><div class="products-heading-actions">${data.capabilities.canTransferInventory && data.stores.length> 1 ? '<button class="button button-secondary button-sm" id="transfer-stock-btn">تحويل مخزون بين الفروع</button>' : ''}${data.capabilities.canAdjustInventory ? `${data.user.role === 'OWNER' && !data.openingInventoryEntry ? `<button class="button button-secondary button-sm" id="opening-inventory-import-btn">${icon('plus', 15)} إضافة المخزن الافتتاحي (إكسيل)</button>` : ''}<button class="button button-secondary button-sm" id="record-damage-btn">تسجيل تالف / هالك</button><button class="button button-secondary button-sm" id="adjust-stock-btn">تسوية سريعة لصنف</button>` : ''}<a class="button button-secondary button-sm" href="/api/reports/export.csv?type=inventory&storeId=${encodeURIComponent(data.selectedStoreId)}" download>تصدير إكسيل</a></div></div>
  <div class="inventory-summary ${isCashier ? '' : 'expense-summary-grid'}">${summaryCardsHtml}
  </div>
  <section class="panel products-panel"><div class="panel-heading"><div><h3>أرصدة الموديلات والمقاسات</h3><p>اضغط على الموديل لعرض مصفوفة الألوان والمقاسات</p></div><label class="table-search">${icon('search', 17)}<input class="local-search" placeholder="بحث" value="${escapeHtml(state.query)}"></label></div>${items.length ? `<div class="table-scroll"><table><thead><tr><th>الموديل</th><th class="col-secondary">الكود</th><th class="col-secondary">الألوان والمقاسات</th><th class="num">الرصيد</th>${!isCashier ? '<th class="table-total col-secondary">التكلفة</th><th class="table-total">سعر البيع</th><th class="table-total col-secondary">المكسب</th>' : '<th class="table-total">سعر البيع</th>'}<th>الحالة</th></tr></thead><tbody>${items.map((product) => `<tr><td><button type="button" class="product-name-action inventory-product-details" data-product-id="${product.id}"><span class="product-avatar ${product.imagePath ? 'has-image' : ''}">${product.imagePath ? renderProductThumb(product) : escapeHtml(product.name.slice(0, 1))}</span><span class="product-name-stack"><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(product.brand || 'عرض المقاسات')}</small></span></button></td><td class="col-secondary"><span class="sku-code"><bdi>${escapeHtml(product.sku)}</bdi></span></td><td class="col-secondary">${product.matrix.isMatrix ? `<div class="model-sub-badges">${product.matrix.rawColors.length ? `<span class="model-chip model-chip-color">${escapeHtml(product.matrix.colorSummaryLabel)}</span>` : ''}${product.matrix.rawSizes.length ? `<span class="model-chip model-chip-size">${escapeHtml(product.matrix.sizeRangeLabel)}</span>` : ''}</div>` : `<small>${product.variants.length} نسخة</small>`}</td><td class="num"><strong><bdi>${product.quantity}</bdi></strong></td>${!isCashier ? (() => {
  const unitRetail = product.unitRetail;
  const unitCost = product.cost;
  const hasRetail = unitRetail && BigInt(unitRetail.amount)> 0n;
  let unitProfitStr = '—';
  let unitProfitClass = 'text-green';
  if (hasRetail && unitCost) {
    const profitMinor = BigInt(unitRetail.amount) - BigInt(unitCost.amount);
    if (profitMinor < 0n) unitProfitClass = 'text-rose';
    unitProfitStr = money({ amount: profitMinor.toString(), currency: unitRetail.currency, decimals: unitRetail.decimals });
  }
  return `
    <td class="table-total col-secondary"><bdi>${unitCost ? money(unitCost) : '—'}</bdi></td>
    <td class="table-total">${hasRetail ? `<strong><bdi>${money(unitRetail)}</bdi></strong>` : '<span class="status-pill status-pending-price">بانتظار التسعير</span>'}</td>
    <td class="table-total col-secondary"><strong class="${unitProfitClass}"><bdi>${unitProfitStr}</bdi></strong></td>
  `;
})() : `
  <td class="table-total">${product.unitRetail && BigInt(product.unitRetail.amount)> 0n ? `<strong><bdi>${money(product.unitRetail)}</bdi></strong>` : '<span class="status-pill status-pending-price">بانتظار التسعير</span>'}</td>
`}<td>${product.hasLowVariant ? '<span class="status-pill status-low">مقاسات تحتاج طلب</span>' : '<span class="status-pill status-complete">متوفر</span>'}</td></tr>`).join('')}</tbody></table></div>` : `<div class="state-block"><strong>لا توجد منتجات في المخزون</strong><p>سجّل فاتورة شراء لإضافة البضاعة للمخزون.</p>${!isCashier ? '<button class="button button-primary button-sm" data-page="suppliers">إضافة فاتورة شراء</button>' : ''}</div>`}</section>`;
}

function currentSalesFilterKey() {
  return `${state.data?.selectedStoreId ?? ''}|${state.salesFrom || ''}|${state.salesTo || ''}|${(state.salesHistorySearch ?? '').trim()}`;
}

function salesView() {
  ensureSalesDefaultFilter();
  const allReturns = state.data.customerReturns ?? [];
  const from = state.salesFrom ?? '';
  const to = state.salesTo ?? '';
  const preset = syncPresetWithDates(state.salesPreset, from, to, ['all', 'today', 'week', 'month', 'year'], 'rolling7', 'all');
  const fallbackSales = (state.data.sales ?? []).filter((sale) => {
    if (!from || !to) return true;
    const itemDay = sale.createdAt ? localDateIso(new Date(sale.createdAt)) : '';
    return Boolean(itemDay && itemDay>= from && itemDay <= to);
  });
  const sales = state.salesHistory ?? fallbackSales;
  const totalCount = state.salesHistoryTotal ?? sales.length;
  const searchQuery = (state.salesHistorySearch ?? '').trim().toLowerCase();
  const hasReturnFilter = Boolean((from && to) || searchQuery);
  const matchingSaleNumbers = new Set(sales.map((sale) => String(sale.saleNumber ?? '').toLowerCase()).filter(Boolean));
  const fallbackReturns = hasReturnFilter
    ? allReturns.filter((item) => {
        if (from && to) {
          const itemDay = item.createdAt ? localDateIso(new Date(item.createdAt)) : '';
          if (!itemDay || itemDay < from || itemDay> to) return false;
        }
        if (searchQuery) {
          const retNum = String(item.returnNumber ?? '').toLowerCase();
          const saleNum = String(item.saleNumber ?? '').toLowerCase();
          const payLabel = String(methodLabel(item.paymentMethod) ?? '').toLowerCase();
          const payRaw = String(item.paymentMethod ?? '').toLowerCase();
          const matchesSelf = retNum.includes(searchQuery) || saleNum.includes(searchQuery) || payLabel.includes(searchQuery) || payRaw.includes(searchQuery);
          const matchesFilteredSale = matchingSaleNumbers.has(saleNum);
          if (!matchesSelf && !matchesFilteredSale) return false;
        }
        return true;
      })
    : allReturns;
  const returns = state.returnsHistory ?? fallbackReturns;
  const returnsTotalCount = state.returnsHistoryTotal ?? returns.length;

  const isCashier = state.data.user.role === 'CASHIER' || Boolean(state.data.capabilities.cashierMode);
  const canViewCogs = Boolean(state.data.capabilities.canViewCogs);
  const sum = state.salesSummary;
  const isGrossProfit = sum?.grossProfit ? BigInt(sum.grossProfit.amount)>= 0n : true;
  const hasReturnsAmt = sum?.returnsTotal && BigInt(sum.returnsTotal.amount ?? '0')> 0n;
  const summaryHtml = sum ? (!isCashier && canViewCogs ? `
    <div class="sales-pricing-summary-strip">
      <div class="sales-pricing-item is-key-figure">
        <small>صافي المبيعات</small>
        <strong><bdi>${money(sum.netSales)}</bdi></strong>
        ${hasReturnsAmt ? `<small class="sales-pricing-sub">قبل المرتجع: <bdi>${money(sum.grossSales)}</bdi> · المرتجع: <bdi>-${money(sum.returnsTotal)}</bdi></small>` : ''}
      </div>
      <div class="sales-pricing-item">
        <small>تكلفة البضاعة</small>
        <strong><bdi>${sum.cogs ? money(sum.cogs) : '—'}</bdi></strong>
      </div>
      <div class="sales-pricing-item ${isGrossProfit ? 'sales-pricing-profit' : 'sales-pricing-loss'}">
        <small>${sum.hasSearch ? 'مكسب الفواتير المطابقة' : 'مكسب المبيعات'}</small>
        <strong><bdi>${sum.grossProfit ? money(sum.grossProfit) : '—'}</bdi></strong>
      </div>
      <div class="sales-pricing-item">
        <small>عدد الفواتير</small>
        <strong><bdi>${sum.invoiceCount ?? totalCount}</bdi> فاتورة</strong>
        <small class="sales-pricing-sub">الإجمالي: <bdi>${sum.netUnits ?? '0'}</bdi> قطعة${sum.returnsCount ? ` · <bdi>${sum.returnsCount}</bdi> مرتجع` : ''}</small>
      </div>
    </div>
  ` : `
    <div class="sales-pricing-summary-strip">
      <div class="sales-pricing-item is-key-figure">
        <small>صافي المبيعات</small>
        <strong><bdi>${money(sum.netSales)}</bdi></strong>
        ${hasReturnsAmt ? `<small class="sales-pricing-sub">قبل المرتجع: <bdi>${money(sum.grossSales)}</bdi></small>` : ''}
      </div>
      <div class="sales-pricing-item sales-pricing-loss">
        <small>إجمالي المرتجعات</small>
        <strong><bdi>-${money(sum.returnsTotal)}</bdi></strong>
      </div>
      <div class="sales-pricing-item">
        <small>عدد الفواتير</small>
        <strong><bdi>${sum.invoiceCount ?? totalCount}</bdi> فاتورة</strong>
        <small class="sales-pricing-sub">الإجمالي: <bdi>${sum.netUnits ?? '0'}</bdi> قطعة</small>
      </div>
    </div>
  `) : '';

  return `
    <div class="page-heading-row">
      <div>
        <p class="page-lead">سجل فواتير البيع والمرتجعات مع البحث بالفترة أو رقم الفاتورة أو اسم المنتج.</p>
      </div>
      <button class="button button-primary button-sm" data-page="pos">${icon('plus', 16)} بيع جديد</button>
    </div>

    <section class="pro-filter-card">
      <div class="pro-filter-pills">
        <button type="button" class="pro-filter-pill ${preset === 'today' ? 'active' : ''}" data-sales-preset="today">اليوم</button>
        <button type="button" class="pro-filter-pill ${preset === 'week' ? 'active' : ''}" data-sales-preset="week">الأسبوع</button>
        <button type="button" class="pro-filter-pill ${preset === 'month' ? 'active' : ''}" data-sales-preset="month">الشهر</button>
        <button type="button" class="pro-filter-pill ${preset === 'year' ? 'active' : ''}" data-sales-preset="year">العام</button>
        <button type="button" class="pro-filter-pill ${preset === 'all' ? 'active' : ''}" data-sales-preset="all">الكل</button>
      </div>
      <form id="sales-history-search" class="pro-date-inputs">
        <div class="pro-search-wrap">
          ${icon('search', 14)}
          <input name="search" value="${escapeHtml(state.salesHistorySearch ?? '')}" placeholder="بحث">
        </div>
        <div class="pro-input-wrap">
          <label>من:</label>
          <input type="date" name="from" value="${from}">
        </div>
        <div class="pro-input-wrap">
          <label>إلى:</label>
          <input type="date" name="to" value="${to}">
        </div>
        <button class="button button-primary button-sm" type="submit">تطبيق</button>
        ${from || to || (state.salesHistorySearch ?? '').trim() ? '<button type="button" id="reset-sales-filter" class="text-action delete-expense-btn">مسح</button>' : ''}
      </form>
    </section>

    ${state.salesHistoryError ? renderInlineErrorState(state.salesHistoryError, 'data-retry-sales') : `
    ${summaryHtml}

    <section class="panel recent-panel">
      <div class="panel-heading">
        <div>
          <h3>فواتير البيع</h3>
          <p>${sales.length} من ${totalCount} فاتورة</p>
        </div>
      </div>
      ${sales.length ? `${salesTable(sales)}${sales.length < totalCount ? '<div class="sales-history-more"><button class="button button-secondary" id="sales-history-more">عرض فواتير أقدم</button></div>' : ''}` : `<div class="empty-chart"><div class="empty-illustration">${icon('chart', 28)}</div><strong>${state.salesHistorySearch ? 'لا توجد فواتير مطابقة للبحث' : 'لا توجد مبيعات مسجلة في هذه الفترة'}</strong><button class="button button-primary" data-page="pos">ابدأ البيع</button></div>`}
    </section>
    `}

    <div class="returns-section-divider">
      <div class="panel-heading">
        <div>
          <h3 style="font-size:var(--fs-14); font-weight:var(--fw-semibold); color: var(--ink);">سجل فواتير المرتجعات السابقة</h3>
          <p style="font-size:var(--fs-12); color: var(--muted);">كل عمليات الاسترجاع المسجلة على فواتير المبيعات مع المبالغ المستردة والمخزون المرتجع</p>
        </div>
        <span class="status-pill status-complete">${state.returnsHistoryError ? 'تعذر التحميل' : (returns.length < returnsTotalCount ? `${returns.length} من ${returnsTotalCount} مرتجع` : `${returnsTotalCount} حركة مرتجع`)}</span>
      </div>
    </div>

    ${state.returnsHistoryError ? renderInlineErrorState(state.returnsHistoryError, 'data-retry-returns') : `
    <details class="panel compact-disclosure" ${returns.length ? 'open' : ''}>
      <summary style="padding:var(--sp-12) var(--sp-16);">
        <span style="font-size:var(--fs-13);font-weight:var(--fw-semibold);color:var(--ink);">عرض جدول المرتجعات التفصيلي</span>
        <div style="display:flex;align-items:center;gap:var(--sp-8);">
          <span class="status-pill status-complete">${returnsTotalCount} مرتجع</span>
          <span class="disclosure-chevron" aria-hidden="true">${icon('chevron', 16)}</span>
        </div>
      </summary>
      <div class="disclosure-content">
        ${returns.length ? `
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>رقم المرتجع</th>
                  <th>الفاتورة الأصلية</th>
                  <th>تاريخ وتوقيت المرتجع</th>
                  <th>النوع / طريقة السداد</th>
                  <th>المبلغ المسترد</th>
                </tr>
              </thead>
              <tbody>
                ${returns.map((item) => `
                  <tr>
                    <td><strong>${escapeHtml(item.returnNumber)}</strong></td>
                    <td><span class="sku-code">${escapeHtml(item.saleNumber)}</span></td>
                    <td>${formatDateTime(item.createdAt)}</td>
                    <td>${item.isExchange ? '<span class="status-pill status-partial">استبدال</span>' : `<span class="payment-chip">${methodLabel(item.paymentMethod)}</span>`}</td>
                    <td class="table-total" style="${item.isExchange ? 'color:var(--muted);' : 'color:var(--danger-ink);'}">${money(typeof item.refundAmount === 'object' ? item.refundAmount : { amount: item.refundAmount, currency: item.currency, decimals: currencyDecimals(item.currency) })}${item.isExchange ? '<small style="display:block;color:var(--muted);font-weight:400;">(قيمة الاستبدال)</small>' : ''}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          ${returns.length < returnsTotalCount ? '<div class="sales-history-more"><button type="button" class="button button-secondary" id="returns-history-more">عرض مرتجعات أقدم</button></div>' : ''}
        ` : `<div class="empty-row">${hasReturnFilter ? 'لا توجد مرتجعات مطابقة للفلتر في هذه الفترة.' : 'لا توجد مرتجعات مسجلة في هذا المتجر حتى الآن.'}</div>`}
      </div>
    </details>
    `}
  `;
}

async function loadShifts() {
  ensureShiftDefaultFilter();
  const storeId = state.data?.selectedStoreId;
  const params = new URLSearchParams();
  if (storeId) params.set('storeId', storeId);
  if (state.shiftFrom) params.set('from', state.shiftFrom);
  if (state.shiftTo) params.set('to', state.shiftTo);
  if (state.shiftUser) params.set('userId', state.shiftUser);
  params.set('tzOffset', String(new Date().getTimezoneOffset()));
  const q = params.toString() ? `?${params.toString()}` : '';
  try {
    state.shiftsData = await api(`/api/shifts${q}`);
    render();
  } catch (err) {
    state.shiftsData = { shifts: [], summary: {}, loadError: err.message };
    render();
    toast(err.message, 'error');
  }
}

function shiftsView() {
  ensureShiftDefaultFilter();
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const format = (v) => money({ amount: v, currency, decimals });
  const isCashier = state.data.user.role === 'CASHIER' || Boolean(state.data.capabilities.cashierMode);
  const shiftFrom = state.shiftFrom || '';
  const shiftTo = state.shiftTo || '';
  const activePreset = syncPresetWithDates(state.shiftPreset, shiftFrom, shiftTo, ['all', 'today', 'week', 'month', 'year'], 'weekMonday', 'all');
  const shiftPeriodLabels = { all: 'جميع الشيفتات المسجلة', today: 'اليوم', week: 'هذا الأسبوع', month: 'هذا الشهر', year: 'هذا العام', custom: 'في الفترة المحددة' };
  const shiftsData = state.shiftsData;

  if (!shiftsData) {
    void loadShifts();
    return `<section class="panel products-panel">${renderTableSkeleton(6)}</section>`;
  }
  if (shiftsData.loadError) {
    return renderInlineErrorState(shiftsData.loadError, 'data-retry-shifts');
  }

  const { shifts = [], summary = {}, hasMore = false } = shiftsData;
  const totalShiftsCount = Number(shiftsData.totalCount ?? summary.totalShifts ?? shifts.length);
  const scopeNote = hasMore ? `لآخر ${shifts.length} شيفت معروض من أصل ${totalShiftsCount}` : null;

  return `
    <div class="page-heading-row">
      <div>
        <p class="page-lead">متابعة بدء وإغلاق الشيفتات، جرد الأدراج، والمبيعات المحققة.</p>
      </div>
      <div class="table-actions-inline">
        ${state.data.activeShift ? `
          ${canPerformCashDrop() ? `<button type="button" class="button button-secondary" id="shifts-cash-drop-btn" data-cash-drop>سحب للخزينة</button>` : ''}
          <button type="button" class="button button-primary" id="shifts-end-now-btn">
            ${icon('clock', 16)} إنهاء الشيفت (<bdi>${escapeHtml(state.data.activeShift.shiftNumber)}</bdi>)
          </button>
        ` : `
          <button type="button" class="button button-primary" id="shifts-start-now-btn">
            ${icon('play', 16)} بدء شيفت
          </button>
        `}
      </div>
    </div>

    ${renderTreasuryOverviewPanel()}

    <section class="pro-filter-card">
      <div class="pro-filter-row">
        <div class="pro-filter-pills">
          <span class="pro-filter-label">
            ${icon('filter', 15)} تصفية الشيفتات:
          </span>
          <button type="button" class="pro-filter-pill ${activePreset === 'all' ? 'active' : ''}" data-shift-preset="all">كل الشيفتات</button>
          <button type="button" class="pro-filter-pill ${activePreset === 'today' ? 'active' : ''}" data-shift-preset="today">اليوم</button>
          <button type="button" class="pro-filter-pill ${activePreset === 'week' ? 'active' : ''}" data-shift-preset="week">هذا الأسبوع</button>
          <button type="button" class="pro-filter-pill ${activePreset === 'month' ? 'active' : ''}" data-shift-preset="month">هذا الشهر</button>
          <button type="button" class="pro-filter-pill ${activePreset === 'year' ? 'active' : ''}" data-shift-preset="year">هذا العام</button>
        </div>
        <form id="shifts-date-filter" class="pro-date-inputs">
          <div class="pro-input-wrap">
            <label>${icon('calendar', 14)} من:</label>
            <input type="date" name="from" value="${state.shiftFrom || ''}">
          </div>
          <div class="pro-input-wrap">
            <label>${icon('calendar', 14)} إلى:</label>
            <input type="date" name="to" value="${state.shiftTo || ''}">
          </div>
          <button type="submit" class="button button-primary button-sm">تطبيق</button>
          ${shiftFrom || shiftTo ? '<button type="button" id="reset-shifts-filter" class="text-action text-rose">مسح الفلتر</button>' : ''}
        </form>
      </div>
    </section>

    ${hasMore ? `
      <div class="callout-warning" style="margin-bottom:var(--sp-12);padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);background:var(--warning-tint);border:1px solid var(--warning);color:var(--warning-ink);font-size:var(--fs-13);">
        عرض آخر ${shifts.length} شيفت من أصل ${totalShiftsCount} شيفت — استخدم فلتر التاريخ لتضييق النطاق.
      </div>
    ` : ''}

    <div class="fm-card-grid">
      <div class="fm-kpi-card">
        <small>إجمالي عدد الشيفتات</small>
        <strong>${totalShiftsCount} شيفت</strong>
        <small>${hasMore ? `المعروض والمحتسب في المبالغ: آخر ${shifts.length} شيفت من أصل ${totalShiftsCount}` : (shiftPeriodLabels[activePreset] ?? 'جميع الشيفتات المسجلة')}</small>
      </div>
      <div class="fm-kpi-card">
        <small>صافي مبيعات الشيفتات</small>
        <strong class="table-total text-green">${format(summary.totalSales ?? '0')}</strong>
        <small>${scopeNote ? `${scopeNote}${BigInt(summary.totalReturns ?? '0') > 0n ? ` · بعد خصم مرتجعات: <bdi dir="ltr">${format(summary.totalReturns)}</bdi>` : ''}` : (BigInt(summary.totalReturns ?? '0') > 0n ? `بعد خصم مرتجعات: <bdi dir="ltr">${format(summary.totalReturns)}</bdi>` : 'المحصل من كافة الفواتير')}</small>
      </div>
      ${!isCashier ? `
        <div class="fm-kpi-card fm-kpi-profit">
          <small class="text-purple">إجمالي أرباح الشيفتات</small>
          <strong class="table-total">${format(summary.totalProfit ?? '0')}</strong>
          <small>${scopeNote ? `مجمل ربح ${scopeNote}` : 'مجمل ربح البضاعة المباعة'}</small>
        </div>
      ` : ''}
      <div class="fm-kpi-card">
        <small>صافي عجز / زيادة الأدراج</small>
        <strong class="${BigInt(summary.totalVariance ?? '0') === 0n ? 'text-green' : BigInt(summary.totalVariance ?? '0')> 0n ? 'text-blue table-total' : 'text-rose table-total'}">
          ${BigInt(summary.totalVariance ?? '0') === 0n ? 'متطابق (0.00)' : format(summary.totalVariance ?? '0')}
        </strong>
        <small>${scopeNote ? `${scopeNote} · ` : ''}${Number(summary.unverifiedShiftsCount ?? 0)> 0 ? `فروقات الجرد الفعلي (باستثناء ${Number(summary.unverifiedShiftsCount)} شيفت مغلق آليًا غير متحقق)` : 'فروقات الجرد الفعلي'}</small>
      </div>
    </div>

    <section class="panel compact-panel">
      <div class="panel-heading">
        <div>
          <h3>${hasMore ? `قائمة الشيفتات المسجلة (عرض آخر ${shifts.length} من أصل ${totalShiftsCount} شيفت)` : `قائمة الشيفتات المسجلة (${shifts.length} شيفت)`}</h3>
          <p>تفاصيل كل شفت، توقيت الحضور والانصراف، مبيعات الكاشير، ورصيد التوريد والتسليم.</p>
        </div>
      </div>

      ${shifts.length ? `
        <div class="table-scroll analytics-scroll-box">
          <table class="compact-table">
            <thead>
              <tr>
                <th>رقم الشيفت</th>
                <th>الموظف</th>
                <th class="col-secondary">التوقيت</th>
                <th class="col-secondary">المدة</th>
                <th class="table-total col-secondary">الافتتاحي</th>
                <th class="table-total">المبيعات</th>
                ${!isCashier ? '<th class="table-total col-secondary">الأرباح</th>' : ''}
                <th class="table-total col-secondary">المتوقع</th>
                <th class="table-total col-secondary">الفعلي</th>
                <th>الفارق</th>
                <th class="table-total col-secondary">لـ الخزينة</th>
                <th class="u-end">الإجراءات</th>
              </tr>
            </thead>
            <tbody>
              ${shifts.map((s) => {
                const isUnverified = s.reconciliationStatus === 'UNVERIFIED_AUTO_CLOSED' || (s.status === 'CLOSED' && s.isCashCountVerified === false);
                const varianceNum = s.variance !== null && s.variance !== undefined ? BigInt(s.variance || '0') : 0n;
                const varianceBadge = varianceNum === 0n
                  ? '<span class="status-pill status-complete">متطابق</span>'
                  : varianceNum> 0n
                  ? `<span class="status-pill status-complete"><bdi dir="ltr">+${format(s.variance)}</bdi> زيادة</span>`
                  : `<span class="status-pill status-low"><bdi dir="ltr">${format(s.variance)}</bdi> عجز</span>`;
                return `
                  <tr>
                    <td><strong class="sku-code"><bdi>${escapeHtml(s.shiftNumber)}</bdi></strong></td>
                    <td><strong>${escapeHtml(s.userName)}</strong> <small class="text-muted">· ${roleLabel(s.userRole)}</small></td>
                    <td class="col-secondary">
                      <bdi>${formatTimeInTz(s.startedAt)}</bdi> · ${formatDateInTz(s.startedAt, { month: 'numeric', day: 'numeric' })}
                    </td>
                    <td class="col-secondary"><span class="sku-code"><bdi>${escapeHtml(s.duration)}</bdi></span></td>
                    <td class="table-total col-secondary"><bdi>${format(s.openingCash)}</bdi></td>
                    <td class="table-total">
                      <strong><bdi>${format(s.salesRevenue)}</bdi></strong>
                    </td>
                    ${!isCashier ? `<td class="table-total col-secondary"><strong><bdi>${format(s.grossProfit ?? '0')}</bdi></strong></td>` : ''}
                    <td class="table-total col-secondary"><bdi>${format(s.expectedCash)}</bdi></td>
                    <td class="table-total col-secondary">${s.status === 'OPEN' ? '—' : isUnverified ? '<span class="text-muted">غير معدود</span>' : `<strong><bdi>${format(s.actualCash)}</bdi></strong>`}</td>
                    <td>${s.status === 'OPEN' ? '<span class="status-pill">قيد العمل</span>' : isUnverified ? '<span class="status-pill status-low">إغلاق آلي</span>' : varianceBadge}</td>
                    <td class="table-total col-secondary">${s.status === 'OPEN' || isUnverified ? '—' : `<strong><bdi>${format(s.handoverCash)}</bdi></strong>`}</td>
                    <td class="u-end">
                      <div class="table-actions-inline">
                        <button type="button" class="row-expand-btn" data-expand-row="shift-${escapeHtml(s.id)}">تفاصيل</button>
                        <button type="button" class="button button-sm button-secondary view-shift-sales-btn" data-shift-id="${s.id}" data-shift-number="${escapeHtml(s.shiftNumber)}">
                          الفواتير (<bdi>${s.salesCount}</bdi>)
                        </button>
                      </div>
                    </td>
                  </tr>
                  <tr class="table-detail-row" data-detail-row="shift-${escapeHtml(s.id)}" hidden>
                    <td colspan="${isCashier ? 11 : 12}">
                      <div class="table-detail-grid">
                        <span>الافتتاحي: <strong><bdi>${format(s.openingCash)}</bdi></strong></span>
                        <span>المتوقع بالدرج: <strong><bdi>${format(s.expectedCash)}</bdi></strong></span>
                        <span>الفعلي: <strong>${s.status === 'OPEN' ? '—' : isUnverified ? 'غير معدود' : `<bdi>${format(s.actualCash)}</bdi>`}</strong></span>
                        <span>المحول للخزينة: <strong>${s.status === 'OPEN' || isUnverified ? '—' : `<bdi>${format(s.handoverCash)}</bdi>`}</strong></span>
                        <span>المدة: <bdi>${escapeHtml(s.duration)}</bdi></span>
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      ` : `
        <div class="state-block">
          <strong>لا توجد شيفتات مسجلة في هذه الفترة</strong>
          <p>افتح شيفت جديد لاحتساب المبيعات وحركات الدرج.</p>
        </div>
      `}
    </section>
  `;
}

async function showShiftSalesModal(shiftId, shiftNumber) {
  const root = getModalRoot();
  root.innerHTML = `
    <div class="modal-backdrop">
      <section class="modal-card invoice-detail-card" role="dialog" aria-modal="true" style="width:min(980px, calc(100vw - 32px)); border-radius:var(--r-dialog);">
        <div class="modal-heading" style="padding:var(--sp-16) var(--sp-24); border-bottom:1px solid var(--line);">
          <div>
            <span class="eyebrow eyebrow-dark">فواتير مبيعات الشيفت</span>
            <div style="display:flex;align-items:center;gap:var(--sp-8);margin-top:var(--sp-2);">
              <h2 style="margin:0;font-size:var(--fs-16);font-weight:var(--fw-semibold);">فواتير الشيفت</h2>
              <span class="invoice-number-chip">#${escapeHtml(shiftNumber)}</span>
            </div>
          </div>
          <button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button>
        </div>
        <div id="shift-sales-content" class="modal-body" style="padding:var(--sp-20) var(--sp-24); overflow-y:auto;">
          <p style="text-align:center;color:var(--muted);">جاري تحميل الفواتير...</p>
        </div>
        <div class="modal-actions" style="margin:0; padding:var(--sp-16) var(--sp-24); border-top:1px solid var(--line); display:flex; justify-content:flex-end;">
          <button type="button" class="button button-secondary" data-close-modal>إغلاق</button>
        </div>
      </section>
    </div>
  `;
  root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));

  try {
    const data = await api(`/api/shifts/${encodeURIComponent(shiftId)}/sales`);
    const currency = data.currency;
    const decimals = currencyDecimals(currency);
    const format = (v) => money({ amount: v, currency, decimals });
    const content = root.querySelector('#shift-sales-content');
    if (!content) return;
    const sales = data.sales ?? [];

    if (!sales.length) {
      content.innerHTML = `<div class="empty-row" style="text-align:center;padding:var(--sp-24);">لم يتم تسجيل أي فواتير بيع خلال هذا الشيفت.</div>`;
      return;
    }

    content.innerHTML = `
      <div class="invoice-table-container">
        <div class="table-scroll analytics-scroll-box" style="max-height:450px; overflow-y:auto; margin:0;">
          <table class="compact-table invoice-table" style="margin:0; width:100%;">
            <thead>
              <tr>
                <th>رقم الفاتورة</th>
                <th>التوقيت</th>
                <th>العميل</th>
                <th>طريقة السداد</th>
                <th style="text-align:center;">القطع</th>
                <th>صافي الفاتورة</th>
                ${sales[0]?.grossProfit !== null && sales[0]?.grossProfit !== undefined ? '<th>الربح المحقق</th>' : ''}
                <th>الحالة</th>
                <th style="text-align:center;">الإيصال</th>
              </tr>
            </thead>
            <tbody>
              ${sales.map((s) => {
                const hasRet = BigInt(s.returnedAmount || '0')> 0n;
                const retBadge = s.returnStatus === 'FULL'
                  ? '<span class="status-pill status-low" style="font-size:var(--fs-12);">مرتجع بالكامل</span>'
                  : s.returnStatus === 'PARTIAL'
                    ? '<span class="status-pill status-partial" style="font-size:var(--fs-12);">مرتجع جزئي</span>'
                    : '<span class="status-pill status-complete" style="font-size:var(--fs-12);">مكتملة</span>';
                return `
                <tr>
                  <td><span class="invoice-number-chip" style="font-size:var(--fs-12);padding:var(--sp-2) var(--sp-8);">#${escapeHtml(s.saleNumber)}</span></td>
                  <td>${formatTimeInTz(s.createdAt)}</td>
                  <td><strong>${escapeHtml(s.customerName)}</strong></td>
                  <td><span class="payment-badge">${methodLabel(s.paymentMethod)}</span></td>
                  <td style="text-align:center;">${hasRet ? `${s.netQty ?? s.soldQty ?? s.itemsCount} من ${s.soldQty ?? s.itemsCount}` : (s.soldQty ?? s.itemsCount)}</td>
                  <td>
                    <strong style="color:var(--success-ink);">${format(s.total)}</strong>
                    ${hasRet ? `<br><small class="sale-return-sub"><span class="line-through-muted">${format(s.originalTotal)}</span> · -${format(s.returnedAmount)}</small>` : ''}
                    ${BigInt(s.laterReturnedAmount || '0') > 0n ? `<br><small class="sale-return-sub" style="color:var(--warning-ink);">مرتجع لاحق: -${format(s.laterReturnedAmount)}</small>` : ''}
                  </td>
                  ${s.grossProfit !== null && s.grossProfit !== undefined ? `<td><strong style="color:var(--purple);">${format(s.grossProfit)}</strong></td>` : ''}
                  <td>${retBadge}</td>
                  <td style="text-align:center;">
                    <button type="button" class="button button-sm button-secondary print-shift-sale-btn" data-sale-id="${s.id}" style="font-size:var(--fs-12);padding:var(--sp-2) var(--sp-8);">
                      معاينة الإيصال
                    </button>
                  </td>
                </tr>
              `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    content.querySelectorAll('.print-shift-sale-btn').forEach((btn) => btn.addEventListener('click', () => {
      void showThermalReceiptModal(btn.dataset.saleId);
    }));
  } catch (err) {
    const content = root.querySelector('#shift-sales-content');
    if (content) content.innerHTML = `<div class="status-pill status-low">${escapeHtml(err.message)}</div>`;
  }
}

function showStartShiftModal() {
  const root = getModalRoot();
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const suggestedVal = decimalPrice({ amount: state.data?.suggestedOpeningCash ?? '0', currency, decimals });

  root.innerHTML = `
    <div class="modal-backdrop">
      <section class="modal-card" role="dialog" aria-modal="true" style="width:min(460px, calc(100vw - 32px));margin:var(--sp-20) auto;">
        <div class="modal-heading" style="padding:var(--sp-16) var(--sp-24);">
          <div>
            <span class="eyebrow eyebrow-dark">نظام الشيفتات والحضور</span>
            <h2>بدء الشيفت وتسجيل الحضور</h2>
          </div>
          <button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button>
        </div>
        <form id="start-shift-form" class="form-stack modal-form" style="padding:var(--sp-20) var(--sp-24);">
          <p style="font-size:var(--fs-13);color:var(--muted);margin:0 0 var(--sp-12);line-height:1.6;">
            أدخل المبلغ المستلم في الدرج (عهدة البداية — القيمة الافتراضية هي المتبقي في الدرج من الشيفت السابق).
          </p>
          <label style="font-weight:var(--fw-semibold);display:flex;flex-direction:column;gap:var(--sp-8);">المبلغ المستلم في الدرج (${currency}) *
            <input name="openingCash" id="start-shift-opening-cash" inputmode="decimal" value="${escapeHtml(suggestedVal)}" required placeholder="0.00" style="font-size:var(--fs-16);font-weight:var(--fw-semibold);color:var(--ink);padding:var(--sp-8) var(--sp-12);" autofocus>
          </label>
          <div class="modal-actions" style="margin-top:var(--sp-16);padding:var(--sp-16) 0 0;">
            <button type="button" class="button button-secondary" data-close-modal>إلغاء</button>
            <button type="submit" class="button shift-start-cta" style="padding:var(--sp-8) var(--sp-20);">بدء الشيفت الآن</button>
          </div>
        </form>
      </section>
    </div>
  `;
  root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));

  const inputEl = root.querySelector('#start-shift-opening-cash');
  inputEl?.focus();
  inputEl?.select();

  let startSubmitting = false;
  const startIdempotencyKey = crypto.randomUUID();
  root.querySelector('#start-shift-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (startSubmitting) return;
    startSubmitting = true;
    const form = e.currentTarget;
    const submitBtn = form.querySelector('[type=submit]');
    submitBtn.disabled = true;
    try {
      const data = new FormData(form);
      const openingCashMinor = toMinor(data.get('openingCash') || '0', decimals);
      const res = await api('/api/shifts/start', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: startIdempotencyKey,
          storeId: state.data.selectedStoreId,
          openingCash: openingCashMinor,
          notes: '',
          tzOffset: new Date().getTimezoneOffset(),
        })
      });
      root.innerHTML = '';
      toast(`تم بدء الشيفت #${res.shift.shiftNumber} بنجاح وتسجيل الحضور`);
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      render();
    } catch (err) {
      startSubmitting = false;
      toast(err.message, 'error');
      submitBtn.disabled = false;
    }
  });
}

async function showEndShiftModal() {
  const root = getModalRoot();
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const format = (v) => money({ amount: v, currency, decimals });
  const isCashier = state.data.user.role === 'CASHIER' || Boolean(state.data.capabilities.cashierMode);

  root.innerHTML = `
    <div class="modal-backdrop">
      <section class="modal-card" role="dialog" aria-modal="true" style="width:min(600px, calc(100vw - 32px));margin:var(--sp-20) auto;">
        <div class="modal-heading" style="padding:var(--sp-16) var(--sp-24);">
          <div>
            <span class="eyebrow eyebrow-dark">نظام الشيفتات والحسابات</span>
            <h2>تقفيل وتسليم الشيفت</h2>
          </div>
          <button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button>
        </div>
        <div id="end-shift-modal-body" class="modal-body" style="padding:var(--sp-20) var(--sp-24);">
          <p style="text-align:center;color:var(--muted);padding:var(--sp-16) 0;">جاري تجميع حركات الشيفت الحالي...</p>
        </div>
      </section>
    </div>
  `;
  root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));

  try {
    const { currentShift } = await api(`/api/shifts/current?storeId=${encodeURIComponent(state.data.selectedStoreId)}`);
    if (!currentShift) {
      root.innerHTML = '';
      toast('لا يوجد شيفت مفتوح حالياً', 'error');
      return;
    }

    const modalBody = root.querySelector('#end-shift-modal-body');
    if (!modalBody) return;
    const expectedCashBig = BigInt(currentShift.expectedCash || '0');
    const expectedCashIsShortage = expectedCashBig < 0n;

    const shiftSummaryCard = `
      <div style="background:var(--surface-soft);border:1px solid var(--line-strong, var(--line));border-radius:var(--r-card);padding:var(--sp-16) var(--sp-16);margin-bottom:var(--sp-16);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:var(--sp-12);margin-bottom:var(--sp-12);font-size:var(--fs-13);">
          <span>الشيفت الحالي: <strong style="color:var(--purple);font-family:var(--font-mono);font-size:var(--fs-14);">${escapeHtml(currentShift.shiftNumber)}</strong></span>
          <span style="color:var(--muted);">بدأ الساعة: <strong style="color:var(--ink);">${formatTimeInTz(currentShift.startedAt)}</strong></span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(190px, 1fr));gap:var(--sp-8) var(--sp-16);font-size:var(--fs-13);border-top:1px dashed var(--line-strong, var(--line));padding-top:var(--sp-12);">
          <div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
            <span style="color:var(--muted);">كاش البداية:</span>
            <strong style="color:var(--ink);">${format(currentShift.openingCash)}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
            <span style="color:var(--muted);">إجمالي المبيعات (${currentShift.salesCount || 0} فاتورة):</span>
            <strong style="color:var(--purple);">${format(currentShift.totalSales)}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
            <span style="color:var(--muted);">مبيعات الكاش المحصلة:</span>
            <strong style="color:var(--success-ink);">+${format(currentShift.cashSales)}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
            <span style="color:var(--muted);">مبيعات البطاقة / المحفظة:</span>
            <strong style="color:var(--ink);">${format(currentShift.electronicSales)}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
            <span style="color:var(--muted);">مرتجعات كاش مسددة:</span>
            <strong style="color:var(--danger-ink);">-${format(currentShift.cashReturns)}</strong>
          </div>
          ${BigInt(currentShift.cashExpenses || '0') > 0n ? `
          <div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
            <span style="color:var(--muted);">مصروفات نقدية من الدرج:</span>
            <strong style="color:var(--danger-ink);">-${format(currentShift.cashExpenses)}</strong>
          </div>` : ''}
          ${BigInt(currentShift.cashSupplierPayments || '0') > 0n ? `
          <div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
            <span style="color:var(--muted);">مدفوعات موردين من الدرج:</span>
            <strong style="color:var(--danger-ink);">-${format(currentShift.cashSupplierPayments)}</strong>
          </div>` : ''}
          ${BigInt(currentShift.cashSupplierRefunds || '0') > 0n ? `
          <div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
            <span style="color:var(--muted);">استرداد نقدي من موردين:</span>
            <strong style="color:var(--success-ink);">+${format(currentShift.cashSupplierRefunds)}</strong>
          </div>` : ''}
          ${BigInt(currentShift.cashTransfersNet || '0') !== 0n ? `
          <div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
            <span style="color:var(--muted);">تحويلات وسحب للخزينة:</span>
            <strong style="color:${BigInt(currentShift.cashTransfersNet) > 0n ? 'var(--success-ink)' : 'var(--danger-ink)'};">${BigInt(currentShift.cashTransfersNet) > 0n ? '+' : '-'}${format((BigInt(currentShift.cashTransfersNet) >= 0n ? BigInt(currentShift.cashTransfersNet) : -BigInt(currentShift.cashTransfersNet)).toString())}</strong>
          </div>` : ''}
          ${(() => {
            const totalOther = BigInt(currentShift.otherDrawerDelta || '0');
            const explained = -BigInt(currentShift.cashExpenses || '0') - BigInt(currentShift.cashSupplierPayments || '0') + BigInt(currentShift.cashSupplierRefunds || '0') + BigInt(currentShift.cashTransfersNet || '0');
            const residual = totalOther - explained;
            if (residual === 0n) return '';
            const absRes = residual >= 0n ? residual : -residual;
            return `<div style="display:flex;justify-content:space-between;gap:var(--sp-8);">
              <span style="color:var(--muted);">حركات درج أخرى:</span>
              <strong style="color:${residual > 0n ? 'var(--success-ink)' : 'var(--danger-ink)'};">${residual > 0n ? '+' : '-'}${format(absRes.toString())}</strong>
            </div>`;
          })()}
        </div>
        <div style="margin-top:var(--sp-12);padding-top:var(--sp-12);border-top:1px solid var(--line-strong, var(--line));display:flex;justify-content:space-between;align-items:center;gap:var(--sp-12);">
          <strong style="font-size:var(--fs-13);color:${expectedCashIsShortage ? 'var(--danger-ink)' : 'var(--ink)'};">${expectedCashIsShortage ? 'العجز النقدي المتوقع:' : 'النقدية المتوقع وجودها بالدرج:'}</strong>
          <strong style="font-size:var(--fs-16);color:${expectedCashIsShortage ? 'var(--danger-ink)' : 'var(--purple)'};">${format(currentShift.expectedCash)}</strong>
        </div>
      </div>
    `;

    if (isCashier) {
      modalBody.innerHTML = `
        ${shiftSummaryCard}
        <form id="end-shift-form" class="form-stack" style="gap:var(--sp-12);">
          <label style="font-weight:var(--fw-semibold);display:flex;flex-direction:column;gap:var(--sp-4);">النقدية الفعلية المعدودة في الدرج عند الإغلاق (${currency}) *
            <input name="actualCash" id="shift-actual-cash" inputmode="decimal" required placeholder="0.00" style="font-size:var(--fs-16);font-weight:var(--fw-semibold);color:var(--ink);padding:var(--sp-8) var(--sp-12);" autofocus>
            <small style="color:var(--muted);font-size:var(--fs-12);">عِدّ النقدية الموجودة بالدرج واكتب القيمة الفعلية لإغلاق الشيفت.</small>
          </label>
          <div id="shift-variance-preview" style="display:none;padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);font-size:var(--fs-12);font-weight:var(--fw-semibold);"></div>
          <label style="font-weight:var(--fw-semibold);display:flex;flex-direction:column;gap:var(--sp-4);">ملاحظات الإغلاق (اختياري)
            <input name="notes" maxlength="250" placeholder="مثال: تم عدّ الدرج ومراجعة الفواتير" style="padding:var(--sp-8) var(--sp-12);">
          </label>
          <div class="modal-actions">
            <button type="button" class="button button-secondary" data-close-modal>إلغاء</button>
            <button type="submit" class="button button-primary">تأكيد وإنهاء الشيفت</button>
          </div>
        </form>
      `;

      modalBody.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));
      const cashInput = modalBody.querySelector('#shift-actual-cash');
      const variancePreview = modalBody.querySelector('#shift-variance-preview');
      cashInput?.focus();
      cashInput?.select();
      cashInput?.addEventListener('input', () => {
        const valStr = cashInput.value.trim();
        if (!valStr || !variancePreview) {
          if (variancePreview) variancePreview.style.display = 'none';
          return;
        }
        try {
          const actualMinor = BigInt(toMinor(valStr, decimals));
          const diff = actualMinor - expectedCashBig;
          variancePreview.style.display = 'block';
          if (diff === 0n) {
            variancePreview.className = 'variance-box variance-match';
            variancePreview.textContent = 'النقدية الفعلية مطابقة للنقدية المتوقعة.';
          } else if (diff < 0n) {
            variancePreview.className = 'variance-box variance-shortage';
            variancePreview.textContent = `يوجد فرق عجز مقارنة بالمتوقع بمقدار: ${format(diff.toString())}`;
          } else {
            variancePreview.className = 'variance-box variance-overage';
            variancePreview.textContent = `توجد زيادة مقارنة بالمتوقع بمقدار: +${format(diff.toString())}`;
          }
        } catch {
          variancePreview.style.display = 'none';
        }
      });

      let cashierEndSubmitting = false;
      const cashierCloseKey = crypto.randomUUID();
      modalBody.querySelector('#end-shift-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (cashierEndSubmitting) return;
        cashierEndSubmitting = true;
        const form = e.currentTarget;
        const submitBtn = form.querySelector('[type=submit]');
        submitBtn.disabled = true;
        try {
          const formData = new FormData(form);
          const enteredMinor = toMinor(formData.get('actualCash') || '0', decimals);
          const res = await api('/api/shifts/end', {
            method: 'POST',
            body: JSON.stringify({
              idempotencyKey: cashierCloseKey,
              shiftId: currentShift.id,
              actualCash: enteredMinor,
              notes: formData.get('notes') || 'تسليم شيفت كاشير',
            })
          });
          root.innerHTML = '';
          toast(`تم إنهاء الشيفت #${res.shift.shiftNumber} بنجاح`);
          invalidateFinancialCaches();
          await loadData(state.data.selectedStoreId);
          render();
        } catch (err) {
          cashierEndSubmitting = false;
          toast(err.message, 'error');
          submitBtn.disabled = false;
        }
      });
      return;
    }

    modalBody.innerHTML = `
      ${shiftSummaryCard}
      <form id="end-shift-form" class="form-stack" style="gap:var(--sp-12);">
        <label style="font-weight:var(--fw-semibold);display:flex;flex-direction:column;gap:var(--sp-4);">النقدية الفعلية المعدودة في الدرج الآن (${currency}) *
          <input name="actualCash" id="shift-actual-cash" inputmode="decimal" required placeholder="المبلغ الفعلي بالدرج" style="font-size:var(--fs-16);font-weight:var(--fw-semibold);color:var(--ink);padding:var(--sp-8) var(--sp-12);">
          <small style="color:var(--muted);font-size:var(--fs-12);">عِدّ النقدية الموجودة في الدرج بدقة واكتب المبلغ هنا</small>
        </label>

        <div id="shift-variance-preview" style="display:none;padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);font-size:var(--fs-12);font-weight:var(--fw-semibold);"></div>

        <label style="font-weight:var(--fw-semibold);display:flex;flex-direction:column;gap:var(--sp-4);">تحويل للخزينة (${currency})
          <input name="transferToSafe" id="shift-transfer-to-safe" inputmode="decimal" placeholder="0.00" value="0.00" style="padding:var(--sp-8) var(--sp-12);">
          <small style="color:var(--muted);font-size:var(--fs-12);">يُحوَّل للخزينة ويبقى الباقي في الدرج للشيفت القادم.</small>
        </label>

        <div id="shift-remaining-drawer-preview" style="display:none;padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);font-size:var(--fs-13);font-weight:var(--fw-semibold);background:var(--surface-soft);border:1px solid var(--line);"></div>

        <label style="font-weight:var(--fw-semibold);display:flex;flex-direction:column;gap:var(--sp-4);">ملاحظات التقفيل والتحويل (اختياري)
          <input name="notes" maxlength="250" placeholder="مثال: تم تقفيل الدرج وتوريد الفائض للخزينة" style="padding:var(--sp-8) var(--sp-12);">
        </label>

        <div class="modal-actions">
          <button type="button" class="button button-secondary" data-close-modal>إلغاء</button>
          <button type="submit" class="button button-primary">تأكيد وإنهاء الشيفت</button>
        </div>
      </form>
    `;

    modalBody.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));
    const actualInput = modalBody.querySelector('#shift-actual-cash');
    const transferInput = modalBody.querySelector('#shift-transfer-to-safe');
    const variancePreview = modalBody.querySelector('#shift-variance-preview');
    const remainingPreview = modalBody.querySelector('#shift-remaining-drawer-preview');

    const updateEndShiftPreviews = () => {
      const valStr = actualInput?.value.trim() ?? '';
      if (!valStr) {
        if (variancePreview) variancePreview.style.display = 'none';
        if (remainingPreview) remainingPreview.style.display = 'none';
        return;
      }
      try {
        const actualMinor = BigInt(toMinor(valStr, decimals));
        const diff = actualMinor - expectedCashBig;
        if (variancePreview) {
          variancePreview.style.display = 'block';
          if (diff === 0n) {
            variancePreview.className = 'variance-box variance-match';
            variancePreview.textContent = 'رصيد الدرج مطابق للمبيعات والنقدية المسجلة.';
          } else if (diff < 0n) {
            variancePreview.className = 'variance-box variance-shortage';
            variancePreview.textContent = `يوجد عجز في الدرج بمقدار: ${format(diff.toString())}`;
          } else {
            variancePreview.className = 'variance-box variance-overage';
            variancePreview.textContent = `توجد زيادة في الدرج بمقدار: +${format(diff.toString())}`;
          }
        }
        if (remainingPreview) {
          const tStr = (transferInput?.value ?? '').trim() || '0';
          const transferMinor = BigInt(toMinor(tStr, decimals));
          remainingPreview.style.display = 'block';
          if (transferMinor> actualMinor) {
            remainingPreview.className = 'variance-box variance-shortage';
            remainingPreview.textContent = 'مبلغ التحويل للخزنة يتجاوز النقدية الفعلية بالدرج.';
          } else {
            const left = actualMinor - transferMinor;
            remainingPreview.className = '';
            remainingPreview.textContent = `المتبقي في الدرج للشيفت القادم: ${format(left.toString())}`;
          }
        }
      } catch {
        if (variancePreview) variancePreview.style.display = 'none';
        if (remainingPreview) remainingPreview.style.display = 'none';
      }
    };

    actualInput?.addEventListener('input', updateEndShiftPreviews);
    transferInput?.addEventListener('input', updateEndShiftPreviews);

    let endSubmitting = false;
    const closeKey = crypto.randomUUID();
    modalBody.querySelector('#end-shift-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (endSubmitting) return;
      endSubmitting = true;
      const form = e.currentTarget;
      const submitBtn = form.querySelector('[type=submit]');
      submitBtn.disabled = true;
      try {
        const formData = new FormData(form);
        const actualMinor = toMinor(formData.get('actualCash') || '0', decimals);
        const transferMinor = toMinor(formData.get('transferToSafe') || '0', decimals);
        const res = await api('/api/shifts/end', {
          method: 'POST',
          body: JSON.stringify({
            idempotencyKey: closeKey,
            shiftId: currentShift.id,
            actualCash: actualMinor,
            transferToSafe: transferMinor,
            notes: formData.get('notes') || '',
          })
        });
        root.innerHTML = '';
        toast(`تم إنهاء الشيفت #${res.shift.shiftNumber} وتقفيل الدرج بنجاح`);
        invalidateFinancialCaches();
        await loadData(state.data.selectedStoreId);
        render();
      } catch (err) {
        endSubmitting = false;
        toast(err.message, 'error');
        submitBtn.disabled = false;
      }
    });
  } catch (err) {
    toast(err.message, 'error');
  }
}


function bindShifts() {
  bindAccounting();
  document.querySelector('#shifts-start-now-btn')?.addEventListener('click', () => {
    showStartShiftModal();
  });
  document.querySelector('#shifts-end-now-btn')?.addEventListener('click', () => {
    showEndShiftModal();
  });
  document.querySelector('[data-retry-shifts]')?.addEventListener('click', async () => {
    state.shiftsData = null;
    render();
    await loadShifts();
  });
  document.querySelectorAll('[data-shift-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const preset = btn.dataset.shiftPreset;
      const range = computeHistoryPresetRange(preset, 'weekMonday');
      state.shiftPreset = preset;
      state.shiftFrom = range.from;
      state.shiftTo = range.to;
      await loadShifts();
    });
  });

  const filterForm = document.querySelector('#shifts-date-filter');
  filterForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = new FormData(filterForm);
    const from = String(data.get('from') || '').trim();
    const to = String(data.get('to') || '').trim();
    if ((from && !to) || (!from && to)) {
      toast('يجب تحديد تاريخي البداية والنهاية معاً أو تركهما فارغين', 'error');
      return;
    }
    if (from && to && from> to) {
      toast('تاريخ البداية لازم يكون قبل تاريخ النهاية', 'error');
      return;
    }
    state.shiftFrom = from;
    state.shiftTo = to;
    state.shiftPreset = syncPresetWithDates(null, from, to, ['all', 'today', 'week', 'month', 'year'], 'weekMonday', 'all');
    await loadShifts();
  });

  document.querySelector('#reset-shifts-filter')?.addEventListener('click', async () => {
    state.shiftPreset = 'all';
    state.shiftFrom = '';
    state.shiftTo = '';
    await loadShifts();
  });

  document.querySelectorAll('.view-shift-sales-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      showShiftSalesModal(btn.dataset.shiftId, btn.dataset.shiftNumber);
    });
  });
}

function supplierReturnItemModal(purchase, itemId, itemName, returnableQty) {
  supplierModal(
    `<p>إرجاع للتاجر: <strong>${escapeHtml(itemName)}</strong><br>الكمية المتاحة للإرجاع: <strong>${returnableQty} قطعة</strong>. سيتم تقليل رصيد حساب التاجر بسعر الشراء وإخراج القطع من المخزن.</p>
    <label>الكمية المراد إرجاعها
      <input name="quantity" type="number" min="1" max="${returnableQty}" step="1" value="1" required autofocus>
    </label>
    <input type="hidden" name="storeId" value="${state.data.selectedStoreId}">
    <input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`,
    'supplier-return-form',
    `/api/purchases/${purchase.id}/returns`,
    (data) => ({
      idempotencyKey: data.idempotencyKey,
      storeId: data.storeId,
      items: [{ purchaseItemId: itemId, quantity: data.quantity }],
    }),
    'تم تسجيل المرتجع وتحديث المخزون ورصيد التاجر بنجاح'
  );
}

function groupPurchaseItemsByModel(purchase, productsCatalog) {
  const modelMap = new Map();
  for (const item of purchase.items ?? []) {
    const parentProduct = (productsCatalog ?? []).find((p) => p.name === item.productName || (p.variants ?? []).some((v) => v.sku === item.sku));
    const modelKey = parentProduct ? parentProduct.id : (item.productName || item.sku);
    const modelName = parentProduct ? parentProduct.name : item.productName;
    const modelSku = parentProduct ? parentProduct.sku : (item.sku.split('-')[0] || item.sku);

    let group = modelMap.get(modelKey);
    if (!group) {
      group = {
        key: modelKey,
        product: parentProduct,
        name: modelName,
        modelSku,
        items: [],
        totalQuantity: 0n,
        totalReturnable: 0n,
        totalCostMinor: 0n,
        totalRetailMinor: 0n,
        retailPricedQuantity: 0n,
        currency: item.unitCost.currency,
        decimals: item.unitCost.decimals,
      };
      modelMap.set(modelKey, group);
    }

    const qty = BigInt(item.quantity);
    const cost = BigInt(item.unitCost.amount);
    group.items.push(item);
    group.totalQuantity += qty;
    group.totalReturnable += BigInt(item.returnableQuantity ?? item.quantity);
    group.totalCostMinor += qty * cost;
    if (item.retailPrice && BigInt(item.retailPrice.amount)> 0n) {
      group.totalRetailMinor += qty * BigInt(item.retailPrice.amount);
      group.retailPricedQuantity += qty;
    }
  }
  return [...modelMap.values()];
}

function showPurchaseModelVariantsModal(modelGroup, purchase, supplier) {
  const root = getModalRoot();
  const currency = modelGroup.currency;
  const decimals = modelGroup.decimals;

  root.innerHTML = `
    <div class="modal-backdrop">
      <section class="modal-card product-variants-modal" role="dialog" aria-modal="true" aria-labelledby="purchase-model-breakdown-title">
        <div class="modal-heading">
          <div>
            <span class="eyebrow eyebrow-dark">فاتورة شراء: ${escapeHtml(purchase.invoiceNumber || purchase.id.slice(0, 8))} · التاجر: ${escapeHtml(supplier.name)}</span>
            <h2 id="purchase-model-breakdown-title">${escapeHtml(modelGroup.name)} (كود الموديل: ${escapeHtml(modelGroup.modelSku)})</h2>
            <p>إجمالي المستلم من هذا الموديل: <strong>${modelGroup.totalQuantity} قطعة</strong> · إجمالي الجملة: <strong>${money({ amount: modelGroup.totalCostMinor.toString(), currency, decimals })}</strong>${modelGroup.totalRetailMinor> 0n ? ` · إجمالي البيع: <strong>${money({ amount: modelGroup.totalRetailMinor.toString(), currency, decimals })}</strong>` : ''}</p>
          </div>
          <button type="button" class="modal-close" data-close-breakdown>×</button>
        </div>

        <div class="modal-body" style="padding:var(--sp-16) var(--sp-20);">
          <div class="table-scroll">
            <table class="invoice-table">
              <thead>
                <tr>
                  <th>اللون والمقاس</th>
                  <th>الكود</th>
                  <th style="text-align:center;">الكمية المستلمة</th>
                  <th>سعر الجملة (الشراء)</th>
                  <th>سعر البيع المحدد</th>
                  <th>إجمالي الجملة</th>
                  <th>المتاح للإرجاع</th>
                  <th>إجراء</th>
                </tr>
              </thead>
              <tbody>
                ${modelGroup.items.map((item) => {
                  const matchedVariant = modelGroup.product?.variants?.find((v) => v.sku === item.sku);
                  const attrLabel = matchedVariant
                    ? Object.entries(matchedVariant.attributes ?? {}).map(([k, val]) => `${modelGroup.product.options?.find((o) => o.key === k)?.name ?? k}: ${val}`).join(' · ')
                    : item.sku;
                  const canReturn = BigInt(item.returnableQuantity ?? item.quantity)> 0n;
                  const itemLineTotal = (BigInt(item.quantity) * BigInt(item.unitCost.amount)).toString();
                  return `
                    <tr>
                      <td><strong>${escapeHtml(attrLabel || 'النسخة الأساسية')}</strong></td>
                      <td><span class="sku-code">${escapeHtml(item.sku)}</span></td>
                      <td style="text-align:center;"><strong>${item.quantity}</strong> قطعة</td>
                      <td>${money(item.unitCost)}</td>
                      <td>${item.retailPrice ? `<strong style="color:var(--purple);">${money(item.retailPrice)}</strong>` : '—'}</td>
                      <td class="table-total">${money({ amount: itemLineTotal, currency, decimals })}</td>
                      <td>${item.returnableQuantity} قطعة</td>
                      <td>
                        ${canReturn ? `
                          <button type="button" class="text-action return-supplier-item-btn" data-purchase="${purchase.id}" data-item="${item.id}" data-name="${escapeHtml(attrLabel)}" data-quantity="${item.returnableQuantity}" style="color:var(--danger-ink);font-weight:var(--fw-semibold);">
                            ↩️ إرجاع للتاجر
                          </button>
                        ` : '<span style="color:var(--muted);font-size:var(--fs-12);">تم الإرجاع</span>'}
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="modal-actions">
          <button type="button" class="button button-secondary" data-close-breakdown>إغلاق</button>
        </div>
      </section>
    </div>
  `;

  const close = () => { root.innerHTML = ''; };
  root.querySelectorAll('[data-close-breakdown]').forEach((b) => b.addEventListener('click', close));

  root.querySelectorAll('.return-supplier-item-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      close();
      supplierReturnItemModal(purchase, btn.dataset.item, btn.dataset.name, btn.dataset.quantity);
    });
  });
}

function currentPurchasesFilterKey() {
  return `${state.data?.selectedStoreId ?? ''}|${state.supplierFrom || ''}|${state.supplierTo || ''}|${(state.supplierSearch ?? '').trim()}`;
}

function suppliersView() {
  const bootstrapSuppliers = state.data.suppliers ?? [];
  const today = localDateIso();
  if (state.supplierFrom === null || state.supplierFrom === undefined || state.supplierTo === null || state.supplierTo === undefined) {
    state.supplierDatePreset = state.supplierDatePreset || 'today';
    state.supplierFrom = today;
    state.supplierTo = today;
  }
  const from = state.supplierFrom ?? '';
  const to = state.supplierTo ?? '';
  const searchQuery = (state.supplierSearch ?? '').trim();
  const hasServerPurchases = state.purchasesKey === currentPurchasesFilterKey() && Array.isArray(state.purchasesHistory);
  const suppliers = state.showArchivedSuppliers
    ? bootstrapSuppliers.filter((supplier) => supplier.isActive === false)
    : (hasServerPurchases && Array.isArray(state.purchasesSuppliers)) ? state.purchasesSuppliers : bootstrapSuppliers.filter((supplier) => supplier.isActive !== false);
  const currency = state.data.company.currency;
  const preset = syncPresetWithDates(state.supplierDatePreset, from, to, ['all', 'today', 'week', 'month', 'year'], 'weekSunday', 'all');

  const filterPurchaseFallback = (p) => {
    if (from && to) {
      const day = p.purchasedAt ? localDateIso(new Date(p.purchasedAt)) : '';
      if (!day || day < from || day> to) return false;
    }
    if (searchQuery) {
      const needle = searchQuery.toLowerCase();
      const inv = String(p.invoiceNumber ?? '').toLowerCase();
      const notes = String(p.notes ?? '').toLowerCase();
      const itemsText = (p.items ?? []).map((i) => `${i.productName ?? ''} ${i.sku ?? ''}`).join(' ').toLowerCase();
      if (!inv.includes(needle) && !notes.includes(needle) && !itemsText.includes(needle)) return false;
    }
    return true;
  };

  const processedSuppliers = suppliers.map((supplier) => {
    if (hasServerPurchases) {
      const loadedPurchases = state.purchasesHistory.filter((p) => p.supplierId === supplier.id);
      return {
        ...supplier,
        purchases: loadedPurchases,
        totalPurchaseCount: Number(supplier.purchaseCount ?? loadedPurchases.length),
        filteredPurchased: String(supplier.totalPurchased ?? '0'),
        filteredPaid: String(supplier.totalPaid ?? '0'),
        filteredDue: String(supplier.balanceDue ?? '0'),
      };
    }
    const purchases = (supplier.purchases ?? []).filter(filterPurchaseFallback);
    const useUnfilteredTotals = !from && !to && !searchQuery && supplier.totalPurchased !== undefined;
    const totalPurchasedMinor = useUnfilteredTotals ? BigInt(supplier.totalPurchased) : purchases.reduce((sum, p) => sum + BigInt(p.totalAmount.amount), 0n);
    const totalPaidMinor = useUnfilteredTotals ? BigInt(supplier.totalPaid) : purchases.reduce((sum, p) => sum + BigInt(p.paidAmount.amount), 0n);
    const balanceDueMinor = useUnfilteredTotals ? BigInt(supplier.balanceDue) : purchases.reduce((sum, p) => sum + BigInt(p.remainingAmount.amount), 0n);
    return {
      ...supplier,
      purchases,
      totalPurchaseCount: useUnfilteredTotals ? Number(supplier.purchaseCount ?? purchases.length) : purchases.length,
      filteredPurchased: totalPurchasedMinor.toString(),
      filteredPaid: totalPaidMinor.toString(),
      filteredDue: balanceDueMinor.toString(),
    };
  });

  const summaryObj = hasServerPurchases ? state.purchasesSummary : null;
  const totalPurchasedAll = summaryObj?.totalPurchased?.amount ?? processedSuppliers.reduce((sum, s) => sum + BigInt(s.filteredPurchased), 0n).toString();
  const totalPaidAll = summaryObj?.totalPaid?.amount ?? processedSuppliers.reduce((sum, s) => sum + BigInt(s.filteredPaid), 0n).toString();
  const totalDueAll = summaryObj?.balanceDue?.amount ?? processedSuppliers.reduce((sum, s) => sum + BigInt(s.filteredDue), 0n).toString();
  const loadedPurchasesCount = hasServerPurchases ? state.purchasesHistory.length : processedSuppliers.reduce((sum, s) => sum + s.purchases.length, 0);
  const totalPurchasesCount = Number(summaryObj?.purchaseCount ?? loadedPurchasesCount);
  const hasMorePurchases = hasServerPurchases && loadedPurchasesCount < totalPurchasesCount;
  const amount = (value) => money({ amount: value, currency, decimals: currencyDecimals(currency) });

  const purchaseDisclosure = (supplier, purchase) => {
    const modelGroups = groupPurchaseItemsByModel(purchase, state.data.products);
    const remainingMinor = BigInt(purchase.remainingAmount.amount);
    const isPaid = remainingMinor === 0n;
    const hasSupplierCredit = remainingMinor < 0n;
    const absRemaining = { ...purchase.remainingAmount, amount: (remainingMinor < 0n ? -remainingMinor : remainingMinor).toString() };
    const invoiceLabel = purchase.invoiceNumber || `PUR-${purchase.id.slice(0, 8).toUpperCase()}`;
    const dateFormatted = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(purchase.purchasedAt));
    const totalPieces = modelGroups.reduce((sum, g) => sum + g.totalQuantity, 0n);
    const hasExpectedRetail = purchase.expectedRetailTotal && BigInt(purchase.expectedRetailTotal.amount)> 0n;
    const expectedProfitMinor = hasExpectedRetail ? (BigInt(purchase.expectedRetailTotal.amount) - BigInt(purchase.totalAmount.amount)) : null;

    const isOpeningDebt = Boolean(purchase.isOpeningDebt || purchase.entryKind === 'OPENING_DEBT');
    return `
      <details class="purchase-card">
        <summary class="purchase-summary-row">
          <div class="purchase-summary-info">
            <span class="purchase-inv-tag">${icon(isOpeningDebt ? 'wallet' : 'box', 14)} <bdi dir="ltr">#${escapeHtml(invoiceLabel)}</bdi></span>
            ${isOpeningDebt ? '<span class="purchase-meta-pill" style="background:var(--warning-tint);color:var(--warning-ink);">مديونية افتتاحية (بدون فاتورة)</span>' : ''}
            <span class="purchase-date-pill">${icon('calendar', 14)} ${dateFormatted}</span>
            <span class="purchase-meta-pill">${isOpeningDebt ? 'سُجلت بواسطة' : 'المستلم'}: <strong>${escapeHtml(purchase.createdByName || 'المسؤول')}</strong></span>
            ${isOpeningDebt ? '' : `<span class="purchase-meta-pill"><strong>${totalPieces} قطعة</strong> في ${modelGroups.length} موديل</span>`}
            ${purchase.targetProfitPercent !== null && purchase.targetProfitPercent !== undefined ? `<span class="purchase-meta-pill" style="color:var(--purple);">هدف ربح: <strong>${purchase.targetProfitPercent}%</strong></span>` : ''}
          </div>
          <div class="purchase-summary-finances">
            <div class="purchase-summary-total">
              <small>${isOpeningDebt ? 'قيمة المديونية' : 'إجمالي الفاتورة'}</small>
              <strong class="table-total">${money(purchase.totalAmount)}</strong>
            </div>
            <span class="status-pill ${isPaid || hasSupplierCredit ? 'status-complete' : 'status-low'}">
              ${isPaid ? '✓ مسددة بالكامل' : hasSupplierCredit ? `لصالح المحل +<bdi dir="ltr">${money(absRemaining)}</bdi>` : `متبقي <bdi dir="ltr">${money(purchase.remainingAmount)}</bdi>`}
            </span>
            <span class="disclosure-chevron" aria-hidden="true">${icon('chevron', 16)}</span>
          </div>
        </summary>

        <div class="purchase-card-body">
          <div class="purchase-finances-grid">
            <div class="purchase-finance-box">
              <small>المورد / التاجر</small>
              <strong>${escapeHtml(supplier.name)}</strong>
            </div>
            <div class="purchase-finance-box paid">
              <small>المدفوع للتاجر</small>
              <strong class="table-total">${money(purchase.paidAmount)}</strong>
            </div>
            <div class="purchase-finance-box ${isPaid || hasSupplierCredit ? 'paid' : 'due'}">
              <small>${hasSupplierCredit ? 'رصيد لصالح المحل عند التاجر' : 'المتبقي للتاجر'}</small>
              <strong class="table-total">${money(hasSupplierCredit ? absRemaining : purchase.remainingAmount)}</strong>
            </div>
            ${hasExpectedRetail ? `
              <div class="purchase-finance-box">
                <small>إجمالي البيع المتوقع / الربح الفعلي</small>
                <strong class="text-purple"><bdi dir="ltr">${money(purchase.expectedRetailTotal)}</bdi> <span class="${expectedProfitMinor>= 0n ? 'text-green' : 'text-rose'}">(<bdi dir="ltr">${expectedProfitMinor>= 0n ? '+' : ''}${money({ ...purchase.expectedRetailTotal, amount: expectedProfitMinor.toString() })}</bdi>)</span></strong>
              </div>
            ` : `
              <div class="purchase-finance-box">
                <small>المسؤول والملاحظات</small>
                <strong>${escapeHtml(purchase.createdByName || 'المسؤول')}${purchase.notes ? ` · ${escapeHtml(purchase.notes)}` : ''}</strong>
              </div>
            `}
          </div>

          ${isOpeningDebt ? '' : `
          <div class="table-scroll">
            <table class="invoice-table" style="margin:var(--sp-4) 0;">
              <thead>
                <tr>
                  <th>الموديل الأساسي / المنتج</th>
                  <th style="text-align:center;">إجمالي الكمية</th>
                  <th>سعر الجملة (للتاجر)</th>
                  <th>سعر البيع المحدد</th>
                  <th>إجمالي تكلفة الموديل</th>
                  <th>الألوان والمقاسات</th>
                </tr>
              </thead>
              <tbody>
                ${modelGroups.map((group) => {
                  const avgCost = group.totalQuantity> 0n ? (group.totalCostMinor / group.totalQuantity).toString() : '0';
                  const avgRetail = group.retailPricedQuantity> 0n ? (group.totalRetailMinor / group.retailPricedQuantity).toString() : null;
                  return `
                    <tr>
                      <td>
                        <div style="display:flex;align-items:center;gap:var(--sp-8);">
                          <span class="product-avatar" style="width:36px;height:36px;border-radius:var(--r-control);background:var(--purple-soft);color:var(--purple);font-size:var(--fs-14);font-weight:var(--fw-semibold);display:grid;place-items:center;">
                            ${escapeHtml(group.name.slice(0, 1))}
                          </span>
                          <div>
                            <strong style="font-size:var(--fs-13);color:var(--ink);">${escapeHtml(group.name)}</strong>
                            <div style="font-size:var(--fs-12);color:var(--muted);margin-top:var(--sp-2);">كود الموديل: <bdi class="sku-code">${escapeHtml(group.modelSku)}</bdi> · <bdi>${group.items.length}</bdi> فرع (مقاس ولون)</div>
                          </div>
                        </div>
                      </td>
                      <td class="cell-center">
                        <span class="status-pill status-complete">${group.totalQuantity} قطعة</span>
                      </td>
                      <td class="table-total">${money({ amount: avgCost, currency: group.currency, decimals: group.decimals })}</td>
                      <td>${avgRetail !== null ? `<strong class="table-total text-purple">${money({ amount: avgRetail, currency: group.currency, decimals: group.decimals })}</strong>` : '<span class="text-muted">—</span>'}</td>
                      <td class="table-total">${money({ amount: group.totalCostMinor.toString(), currency: group.currency, decimals: group.decimals })}</td>
                      <td>
                        <button type="button" class="button button-secondary button-sm view-model-sizes-btn" data-purchase-id="${purchase.id}" data-model-key="${escapeHtml(group.key)}">
                          عرض المقاسات والألوان (${group.items.length})
                        </button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          `}

          <div class="purchase-footer-bar">
            <div class="purchase-footer-buttons">
              ${remainingMinor> 0n ? `
                <button type="button" class="button button-primary button-sm pay-purchase" data-purchase="${purchase.id}" data-remaining="${purchase.remainingAmount.amount}">
                  ${icon('wallet', 15)} تسجيل سداد للتاجر
                </button>
              ` : hasSupplierCredit ? `<span class="status-pill status-complete">رصيد مرتجع لصالح المحل +<bdi dir="ltr">${money(absRemaining)}</bdi></span>` : '<span class="status-pill status-complete">✓ مسددة بالكامل</span>'}
              ${isOpeningDebt ? '' : `<button type="button" class="button button-secondary button-sm print-purchase-labels" data-purchase-id="${purchase.id}">طباعة باركود العلب</button>`}
              <button type="button" class="button button-secondary button-sm edit-purchase-meta" data-purchase-id="${purchase.id}">
                ${isOpeningDebt ? 'تعديل المديونية' : 'تعديل بيانات الفاتورة'}
              </button>
            </div>
            <div class="purchase-footer-meta">
              ${purchase.payments.length ? `<span class="purchase-meta-chip">${icon('check', 13)} تم تسجيل ${purchase.payments.length} دفعة سداد</span>` : ''}
              ${purchase.returns.length ? `<span class="purchase-meta-chip chip-return">${purchase.returns.length} مرتجع</span>` : ''}
            </div>
          </div>

          ${purchase.payments.length || purchase.returns.length ? `
            <details class="compact-disclosure">
              <summary>
                <span>سجل حركات السداد والمرتجعات (${purchase.payments.length + purchase.returns.length} حركة)</span>
                <span class="disclosure-chevron">${icon('chevron', 14)}</span>
              </summary>
              <div class="disclosure-content">
                ${purchase.payments.map((p) => `
                  <div class="invoice-history-row">
                    <span>سداد ${methodLabel(p.paymentMethod)} بواسطة <strong>${escapeHtml(p.createdByName || 'المسؤول')}</strong> · ${formatDateInTz(p.paidAt, { year: 'numeric', month: 'numeric', day: 'numeric' })}${p.updatedAt ? ` <small style="color:var(--muted);">(عُدّلت في ${formatDateInTz(p.updatedAt, { year: 'numeric', month: 'numeric', day: 'numeric' })})</small>` : ''}</span>
                    <div style="display:flex;align-items:center;gap:var(--sp-8);">
                      <strong class="table-total text-green">${money(p.amount)}</strong>
                      ${['OWNER', 'STORE_MANAGER'].includes(state.data.user?.role) ? `
                        <button type="button" class="text-action edit-supplier-payment" data-purchase-id="${purchase.id}" data-payment-id="${escapeHtml(p.id)}">تعديل</button>
                        <button type="button" class="text-action delete-supplier-payment" data-purchase-id="${purchase.id}" data-payment-id="${escapeHtml(p.id)}" style="color:var(--danger-ink);">إلغاء</button>
                      ` : ''}
                    </div>
                  </div>
                `).join('')}
                ${purchase.returns.map((r) => `
                  <div class="invoice-history-row text-rose">
                    <span>مرتجع ${escapeHtml(r.returnNumber)} · ${formatDateInTz(r.createdAt, { year: 'numeric', month: 'numeric', day: 'numeric' })}</span>
                    <strong class="table-total">${money(r.creditAmount)}</strong>
                  </div>
                `).join('')}
              </div>
            </details>
          ` : ''}
        </div>
      </details>
    `;
  };

  return `
    <div class="page-heading-row">
      <div>
        <p class="page-lead">إدارة حسابات التجار ومتابعة فواتير الشراء والاستلام والدفعات حسب التاريخ.</p>
      </div>
      <div class="suppliers-heading-actions">
        <button class="button button-secondary" id="new-supplier">إضافة تاجر</button>
        ${!state.data.hasOpeningSupplierDebts ? '<button class="button button-secondary" id="new-opening-debt">+ إضافة الديون الافتتاحية</button>' : ''}
        <button class="button button-secondary" id="new-category">إضافة فئة</button>
        <button class="button button-secondary" id="toggle-archived-suppliers">${state.showArchivedSuppliers ? 'عرض التجار النشطين' : 'أرشيف التجار'}</button>
        <button class="button button-primary" id="new-purchase">تسجيل فاتورة شراء</button>
        ${state.data.developmentResetAvailable ? '<button class="button button-danger" id="open-development-reset">مسح البيانات التجريبية</button>' : ''}
      </div>
    </div>

    <section class="pro-filter-card">
      <div class="pro-filter-row pro-filter-row-presets">
        <div class="pro-filter-pills">
          <span class="pro-filter-label">
            ${icon('filter', 15)} تصفية الفواتير:
          </span>
          <button type="button" class="pro-filter-pill ${preset === 'all' ? 'active' : ''}" data-sup-preset="all">كل الفواتير</button>
          <button type="button" class="pro-filter-pill ${preset === 'today' ? 'active' : ''}" data-sup-preset="today">اليوم</button>
          <button type="button" class="pro-filter-pill ${preset === 'week' ? 'active' : ''}" data-sup-preset="week">هذا الأسبوع</button>
          <button type="button" class="pro-filter-pill ${preset === 'month' ? 'active' : ''}" data-sup-preset="month">هذا الشهر</button>
          <button type="button" class="pro-filter-pill ${preset === 'year' ? 'active' : ''}" data-sup-preset="year">هذا العام</button>
        </div>
      </div>
      <form id="supplier-date-filter" class="pro-filter-row pro-filter-row-split">
        <div class="pro-search-wrap">
          ${icon('search', 16)}
          <input name="search" value="${escapeHtml(state.supplierSearch ?? '')}" placeholder="ابحث برقم فاتورة الشراء أو اسم الصنف أو الكود...">
        </div>
        <div class="pro-date-inputs">
          <div class="pro-input-wrap">
            <label>${icon('calendar', 14)} من:</label>
            <input type="date" name="from" value="${from}">
          </div>
          <div class="pro-input-wrap">
            <label>${icon('calendar', 14)} إلى:</label>
            <input type="date" name="to" value="${to}">
          </div>
          <button type="submit" class="button button-primary button-sm">تطبيق</button>
          ${from || to || searchQuery ? '<button type="button" class="text-action reset-sup-filter text-rose">مسح</button>' : ''}
        </div>
      </form>
    </section>

    <div class="inventory-summary expense-summary-grid">
      <div class="inventory-summary-card">
        <span class="summary-badge summary-indigo">${icon('users', 18)}</span>
        <div><small>التجار المسجلون</small><strong>${suppliers.length}</strong></div>
      </div>
      <div class="inventory-summary-card">
        <span class="summary-badge summary-teal">${icon('bag', 18)}</span>
        <div><small>إجمالي المشتريات ${from || to || searchQuery ? '(في الفترة)' : ''}</small><strong class="table-total">${amount(totalPurchasedAll)}</strong></div>
      </div>
      <div class="inventory-summary-card">
        <span class="summary-badge summary-green">${icon('check', 18)}</span>
        <div><small>تم السداد للتجار ${from || to || searchQuery ? '(في الفترة)' : ''}</small><strong class="table-total text-green">${amount(totalPaidAll)}</strong></div>
      </div>
      <div class="inventory-summary-card">
        <span class="summary-badge ${BigInt(totalDueAll) < 0n ? 'summary-green' : 'summary-amber'}">${icon('wallet', 18)}</span>
        <div><small>${BigInt(totalDueAll) < 0n ? 'رصيد لصالح المحل عند التجار' : 'مستحق للتجار'} ${from || to || searchQuery ? '(في الفترة)' : ''}</small><strong class="table-total ${BigInt(totalDueAll)> 0n ? 'text-rose' : BigInt(totalDueAll) < 0n ? 'text-green' : ''}">${amount((BigInt(totalDueAll) < 0n ? -BigInt(totalDueAll) : BigInt(totalDueAll)).toString())}</strong></div>
      </div>
    </div>

    ${processedSuppliers.length ? processedSuppliers.map((supplier) => {
      const dueMinor = BigInt(supplier.filteredDue);
      const absDueStr = (dueMinor < 0n ? -dueMinor : dueMinor).toString();
      const creditAvailable = BigInt(supplier.creditFromSupplier ?? '0');
      const refundsList = supplier.supplierRefunds ?? [];
      return `
      <details class="supplier-card" open>
        <summary class="supplier-summary-bar">
          <div class="supplier-summary-main">
            <span class="product-avatar">
              ${escapeHtml(supplier.name.slice(0, 1))}
            </span>
            <div>
              <h3>${escapeHtml(supplier.name)}${supplier.isActive === false ? ' <small class="status-pill">مؤرشف</small>' : ''}</h3>
              <p>${escapeHtml(supplier.phone || 'بدون رقم هاتف')} · ${supplier.totalPurchaseCount ?? supplier.purchases.length} فاتورة مسجلة${supplier.purchases.length < (supplier.totalPurchaseCount ?? supplier.purchases.length) ? ` (معروض ${supplier.purchases.length})` : ''}</p>
            </div>
            <div class="supplier-meta-pills">
              <span class="purchase-meta-pill">مشتريات: <strong class="table-total">${amount(supplier.filteredPurchased)}</strong></span>
              <span class="purchase-meta-pill text-green">مدفوع: <strong class="table-total text-green">${amount(supplier.filteredPaid)}</strong></span>
              ${dueMinor < 0n
                ? `<span class="purchase-meta-pill text-green">لصالح المحل عند التاجر: <strong class="table-total text-green">${amount(absDueStr)}</strong></span>`
                : `<span class="purchase-meta-pill ${dueMinor> 0n ? 'text-rose' : 'text-green'}">متبقي: <strong class="table-total ${dueMinor> 0n ? 'text-rose' : 'text-green'}">${amount(absDueStr)}</strong></span>`
              }
            </div>
          </div>
          <div class="supplier-summary-actions">
            <button type="button" class="button button-secondary button-sm edit-supplier-btn" data-supplier="${supplier.id}">تعديل</button>
            <button type="button" class="button button-secondary button-sm toggle-supplier-archive" data-supplier="${supplier.id}" data-active="${supplier.isActive === false ? '0' : '1'}">${supplier.isActive === false ? 'إعادة تفعيل' : 'أرشفة'}</button>
            ${creditAvailable> 0n ? `<button type="button" class="button button-primary button-sm collect-supplier-refund" data-supplier="${supplier.id}" data-supplier-name="${escapeHtml(supplier.name)}" data-credit="${creditAvailable.toString()}">استلام مرتجع نقدي</button>` : ''}
            <span class="disclosure-chevron" aria-hidden="true">${icon('chevron', 16)}</span>
          </div>
        </summary>
        ${refundsList.length ? `<div class="disclosure-content" style="padding:var(--sp-8) var(--sp-16);border-bottom:1px solid var(--line);">${refundsList.map((rf) => `<div class="invoice-history-row"><span>استرداد نقدي من التاجر (${rf.paymentMethod === 'CASH' ? 'الدرج النقدي' : rf.paymentMethod === 'CASH_SAFE' ? 'الخزينة' : 'تحويل بنكي'}) بواسطة <strong>${escapeHtml(rf.createdByName || 'المسؤول')}</strong> · ${formatDateInTz(rf.refundedAt, { year: 'numeric', month: 'numeric', day: 'numeric' })}</span><strong class="table-total text-green">+${money(rf.amount)}</strong></div>`).join('')}</div>` : ''}
        ${supplier.purchases.length ? `<div class="purchase-list-scroll">${supplier.purchases.map((purchase) => purchaseDisclosure(supplier, purchase)).join('')}</div>` : '<div class="empty-row" style="padding:var(--sp-16);">لا توجد فواتير شراء في هذه الفترة المحددة لهذا التاجر.</div>'}
      </details>
    `; }).join('') : `
      <section class="panel empty-chart">
        <div class="empty-illustration">${icon('users', 28)}</div>
        <strong>لا يوجد تجار مسجلون بعد</strong>
        <p>استخدم الأزرار في الأعلى لإضافة تاجر، أو تسجيل الديون الافتتاحية، أو تسجيل فاتورة شراء.</p>
      </section>
    `}
    ${hasMorePurchases ? `<div class="sales-history-more"><button type="button" class="button button-secondary" id="purchases-history-more">عرض فواتير أقدم (${loadedPurchasesCount} من ${totalPurchasesCount})</button></div>` : ''}
  `;
}

function profitLossView() {
  document.querySelector('#btn-pl-to-financial-map')?.addEventListener('click', () => {
    state.page = 'financial-map';
    render();
  });
  const today = localDateIso();
  const from = state.reportFrom ?? today, to = state.reportTo ?? today;
  const activePlRange = syncPresetWithDates(state.plRange, from, to, ['today', '7d', '30d', 'month', 'year'], null, 'today');
  const report = state.report;
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);

  let contentHtml = '';
  if (state.reportError) {
    contentHtml = renderInlineErrorState(state.reportError, 'data-retry-pl');
  } else if (report) {
    const directExpAmt = BigInt(report.profitLoss.directExpenses.amount);
    const monthlyExpAmt = BigInt(report.profitLoss.monthlyExpenses.amount);
    const totalExpAmt = directExpAmt + monthlyExpAmt;
    const invAdjAmt = BigInt(report.profitLoss.inventoryAdjustmentsLoss?.amount ?? '0');
    const shiftVarLossAmt = BigInt(report.profitLoss.shiftCashVarianceLoss?.amount ?? '0');
    const totalDeductionsAmt = totalExpAmt + invAdjAmt + shiftVarLossAmt;
    const netProfitAmt = BigInt(report.profitLoss.operatingProfit.amount);
    const isProfit = netProfitAmt>= 0n;
    const expenseItems = report.expenseItems ?? [];
    const pendingUnpaidAmt = BigInt(report.cashFlow?.pendingUnpaidObligations?.amount ?? '0');
    const missingMonthlyCount = (report.missingMonthlyActuals ?? []).length;

    contentHtml = `
      <div class="compact-kpi-grid">
        <article class="compact-kpi-card">
          <div class="compact-kpi-top"><span>إجمالي المبيعات (الصافي)</span><span class="kpi-tag kpi-tag-indigo">${report.from} ← ${report.to}</span></div>
          <strong class="compact-kpi-value">${money(report.profitLoss.netSales)}</strong>
          <small>بعد خصم مرتجعات بقيمة ${money(report.profitLoss.returns)}</small>
        </article>
        <article class="compact-kpi-card">
          <div class="compact-kpi-top"><span>تكلفة البضاعة المباعة</span><span class="kpi-tag kpi-tag-amber">التكلفة الأصلية</span></div>
          <strong class="compact-kpi-value">${money(report.profitLoss.cogs)}</strong>
          <small>سعر شراء البضاعة التي تم بيعها في الفترة</small>
        </article>
        <article class="compact-kpi-card">
          <div class="compact-kpi-top"><span>إجمالي المصروفات والتشغيل</span><span class="kpi-tag kpi-tag-amber">مصروفات المتجر (${report.pagination?.expenseItemsTotal ?? report.expenseItemsTotal ?? expenseItems.length})</span></div>
          <strong class="compact-kpi-value">${money({ amount: totalDeductionsAmt.toString(), currency, decimals })}</strong>
          <small>يومية: ${money(report.profitLoss.directExpenses)} · شهرية/إيجار: ${money(report.profitLoss.monthlyExpenses)}${invAdjAmt !== 0n ? ` · تسوية مخزون: ${money({ amount: invAdjAmt.toString(), currency, decimals })}` : ''}${shiftVarLossAmt !== 0n ? ` · فرق درج: ${money({ amount: shiftVarLossAmt.toString(), currency, decimals })}` : ''}</small>
        </article>
        <article class="compact-kpi-card ${isProfit ? 'compact-kpi-positive' : 'compact-kpi-negative'}" style="border-width:2px;">
          <div class="compact-kpi-top"><span>${isProfit ? 'الأرباح الصافية' : 'صافي الخسائر'}</span><span class="kpi-tag ${isProfit ? 'kpi-tag-green' : 'kpi-tag-red'}">${isProfit ? 'مكسب صافي' : 'خسارة صافية (-)'}</span></div>
          <strong class="compact-kpi-value" style="font-size:var(--fs-20);color:${isProfit ? 'var(--success-ink)' : 'var(--danger-ink)'};">${money(report.profitLoss.operatingProfit)}</strong>
          <small>${isProfit ? 'صافي المكسب بعد خصم التكلفة وكل المصروفات' : 'صافي الخسارة بعد خصم التكلفة وكل المصروفات'}${report.cashPosition?.netCashRemaining ? ` · الرصيد النقدي المتبقي (رصيد تراكمي): <strong>${money(report.cashPosition.netCashRemaining)}</strong>` : ''}</small>
        </article>
      </div>

      ${(pendingUnpaidAmt> 0n || missingMonthlyCount> 0) ? `
        <div class="callout-warning" style="margin-bottom:var(--sp-12);padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);background:var(--warning-tint);border:1px solid var(--warning);color:var(--warning-ink);font-size:var(--fs-13);display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);flex-wrap:wrap;">
          <span>تنبيه التزامات شهرية: ${pendingUnpaidAmt> 0n ? `توجد التزامات شهرية غير مسددة بقيمة <strong>${money(report.cashFlow.pendingUnpaidObligations)}</strong>` : ''}${pendingUnpaidAmt> 0n && missingMonthlyCount> 0 ? ' · ' : ''}${missingMonthlyCount> 0 ? `عدد ${missingMonthlyCount} بنود شهرية لم تُسجل فواتيرها الفعلية بعد` : ''} (لا تُخصم من صافي الربح إلا بعد السداد الفعلي).</span>
          <button type="button" class="button button-secondary button-sm" data-page="expenses">مراجعة المصروفات</button>
        </div>
      ` : ''}

      <section class="panel compact-panel" style="margin-top:var(--sp-12);">
        <div class="panel-heading"><div><h3>ملخص الأرباح والخسائر العام</h3><p>صافي المبيعات − تكلفة البضاعة المباعة = ربح البضاعة − كل مصروفات الفترة (يومية وإيجارات وفواتير) = صافي الربح أو الخسارة</p></div></div>
        <div class="table-scroll">
          <table class="compact-table">
            <thead>
              <tr><th>البيان</th><th style="text-align:end;">المبلغ</th><th>الحالة</th></tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>إجمالي المبيعات (الصافي بعد المرتجعات والخصومات)</strong><br><small>إجمالي الفواتير (قبل الخصم) <span class="table-total">${money(report.profitLoss.grossSales)}</span> − خصومات <span class="table-total">${money(report.profitLoss.discounts)}</span> − مرتجعات <span class="table-total">${money(report.profitLoss.returns)}</span></small></td>
                <td style="text-align:end;" class="table-total">${money(report.profitLoss.netSales)}</td>
                <td><span class="status-pill status-complete">إيراد (+)</span></td>
              </tr>
              <tr>
                <td><strong>يُخصم: تكلفة البضاعة المباعة</strong><br><small>التكلفة الأصلية للبضاعة التي تم بيعها في الفترة</small></td>
                <td style="text-align:end;" class="table-total">${money(report.profitLoss.cogs)}</td>
                <td><span class="status-pill status-low">خصم (-)</span></td>
              </tr>
              <tr style="background:var(--surface-soft);">
                <td><strong>مجمل ربح البضاعة</strong></td>
                <td style="text-align:end;" class="table-total"><strong>${money(report.profitLoss.grossProfit)}</strong></td>
                <td><span>ربح البيع قبل المصروفات</span></td>
              </tr>
              <tr>
                <td><strong>يُخصم: المصروفات اليومية والتشغيلية</strong><br><small>نثريات، تشغيل، صيانة، ومصروفات يومية مسجلة</small></td>
                <td style="text-align:end;" class="table-total">${money(report.profitLoss.directExpenses)}</td>
                <td><span class="status-pill status-low">خصم (-)</span></td>
              </tr>
              <tr>
                <td><strong>يُخصم: المصروفات الشهرية والإيجارات</strong><br><small>إيجار، كهرباء، رواتب، والتزامات شهرية مسددة في الفترة</small></td>
                <td style="text-align:end;" class="table-total">${money(report.profitLoss.monthlyExpenses)}</td>
                <td><span class="status-pill status-low">خصم (-)</span></td>
              </tr>
              ${invAdjAmt !== 0n ? `
                <tr>
                  <td><strong>${invAdjAmt> 0n ? 'يُخصم: تالف وعجز تسويات المخزون' : 'يُضاف: فائض تسويات وجرد المخزون'}</strong><br><small>تعديلات المخزون والتالف المحسوبة بالتكلفة</small></td>
                  <td style="text-align:end;" class="table-total">${money({ amount: (invAdjAmt>= 0n ? invAdjAmt : -invAdjAmt).toString(), currency, decimals })}</td>
                  <td><span class="status-pill ${invAdjAmt> 0n ? 'status-low' : 'status-complete'}">${invAdjAmt> 0n ? 'خصم (-)' : 'إضافة (+)'}</span></td>
                </tr>
              ` : ''}
              ${shiftVarLossAmt !== 0n ? `
                <tr>
                  <td><strong>${shiftVarLossAmt> 0n ? 'يُخصم: عجز تقفيل الدرج النقدي' : 'يُضاف: فائض تقفيل الدرج النقدي'}</strong><br><small>فروق النقدية الفعلية عند إغلاق الشفتات</small></td>
                  <td style="text-align:end;" class="table-total">${money({ amount: (shiftVarLossAmt>= 0n ? shiftVarLossAmt : -shiftVarLossAmt).toString(), currency, decimals })}</td>
                  <td><span class="status-pill ${shiftVarLossAmt> 0n ? 'status-low' : 'status-complete'}">${shiftVarLossAmt> 0n ? 'خصم (-)' : 'إضافة (+)'}</span></td>
                </tr>
              ` : ''}
              <tr style="border-top:2px solid var(--line);background:color-mix(in srgb,${isProfit ? 'var(--brand-soft)' : 'var(--rose-soft)'} 50%,var(--panel));">
                <td><strong style="font-size:var(--fs-14);">صافي الربح والخسارة (${isProfit ? 'مكسب' : 'خسارة'})</strong></td>
                <td style="text-align:end;" class="table-total"><strong style="font-size:var(--fs-16);color:${isProfit ? 'var(--success-ink)' : 'var(--danger-ink)'};">${money(report.profitLoss.operatingProfit)}</strong></td>
                <td><span class="status-pill ${isProfit ? 'status-complete' : 'status-low'}">${isProfit ? 'مكسب صافي' : 'خسارة (-)'}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="panel compact-panel" style="margin-top:var(--sp-12);">
        <div class="panel-heading">
          <div>
            <h3>تفاصيل المصروفات المسجلة خلال الفترة (${escapeHtml(report.from)} ← ${escapeHtml(report.to)})</h3>
            <p>كل المصروفات اليومية والشهرية (الإيجارات والرواتب والفواتير) المخصومة في تقرير الأرباح والخسائر</p>
          </div>
          <span class="status-pill ${(report.pagination?.expenseItemsTotal ?? expenseItems.length) ? 'status-low' : 'status-complete'}">إجمالي الفترة: ${money({ amount: totalExpAmt.toString(), currency, decimals })}</span>
        </div>
        ${expenseItems.length ? `
          <div class="table-scroll">
            <table class="compact-table">
              <thead>
                <tr>
                  <th>تاريخ المصروف</th>
                  <th>البند</th>
                  <th>النوع</th>
                  <th>طريقة الدفع</th>
                  <th>ملاحظات</th>
                  <th>المسؤول</th>
                  <th style="text-align:end;">المبلغ</th>
                </tr>
              </thead>
              <tbody>
                ${expenseItems.map((item) => `
                  <tr>
                    <td>${escapeHtml(item.expenseDate)}</td>
                    <td><strong>${escapeHtml(item.categoryName)}</strong></td>
                    <td><span class="status-pill ${item.type === 'MONTHLY' ? 'status-partial' : 'status-low'}" style="font-size:var(--fs-12);">${item.type === 'MONTHLY' ? escapeHtml(item.obligationType || 'التزام شهري') : 'مصروف يومي'}</span></td>
                    <td><span class="payment-badge">${methodLabel(item.paymentMethod)}</span></td>
                    <td>${item.notes ? escapeHtml(item.notes) : '—'}</td>
                    <td>${escapeHtml(item.actorName || 'المسؤول')}</td>
                    <td style="text-align:end;" class="table-total"><strong style="color:var(--danger-ink);">${money(item.amount)}</strong></td>
                  </tr>
                `).join('')}
              </tbody>
              <tfoot>
                <tr style="background:var(--surface-soft);font-weight:var(--fw-semibold);">
                  <td colspan="6"><strong>إجمالي مصروفات الفترة (${report.pagination?.expenseItemsTotal ?? report.expenseItemsTotal ?? expenseItems.length} بند${expenseItems.length < (report.pagination?.expenseItemsTotal ?? report.expenseItemsTotal ?? expenseItems.length) ? ` — المعروض ${expenseItems.length}` : ''})</strong></td>
                  <td style="text-align:end;" class="table-total"><strong style="color:var(--danger-ink);">${money({ amount: totalExpAmt.toString(), currency, decimals })}</strong></td>
                </tr>
              </tfoot>
            </table>
          </div>
        ` : `<div class="empty-row">لا توجد مصروفات مسجلة خلال الفترة من ${escapeHtml(report.from)} إلى ${escapeHtml(report.to)}.</div>`}
        ${(() => {
          const expLimit = report.pagination?.expenseLimit ?? report.pagination?.limit ?? 100;
          const expOffset = report.pagination?.expenseOffset ?? report.pagination?.offset ?? 0;
          const expTotal = report.pagination?.expenseItemsTotal ?? report.expenseItemsTotal ?? expenseItems.length;
          const expPageCount = Math.max(1, Math.ceil(expTotal / expLimit));
          const expPageNum = Math.floor(expOffset / expLimit) + 1;
          return expPageCount > 1
            ? `<nav class="pl-pagination" aria-label="صفحات المصروفات"><button type="button" class="button button-secondary button-sm" data-pl-page="${Math.max(0, expOffset - expLimit)}" ${expOffset === 0 ? 'disabled' : ''}>السابق</button><span>صفحة ${expPageNum} من ${expPageCount}</span><button type="button" class="button button-secondary button-sm" data-pl-page="${expOffset + expLimit}" ${expPageNum >= expPageCount ? 'disabled' : ''}>التالي</button></nav>`
            : '';
        })()}
      </section>

      <section class="panel compact-panel" style="margin-top:var(--sp-12);">
        <div class="panel-heading"><div><h3>مدفوعات التجار خلال الفترة</h3><p>الدفعات الابتدائية والأقساط والتعديلات المسجلة في الدفاتر</p></div><span class="status-pill">إجمالي الفترة: ${money(report.supplierPayments?.totalPaid)}</span></div>
        ${(report.supplierPayments?.items ?? []).length ? `<div class="table-scroll"><table class="compact-table"><thead><tr><th>التاريخ</th><th>التاجر</th><th>رقم الفاتورة</th><th>نوع الدفعة</th><th>طريقة الدفع</th><th>المسؤول</th><th>المبلغ</th></tr></thead><tbody>${report.supplierPayments.items.map((item) => `<tr><td>${escapeHtml(item.paidAt ? localDateIso(new Date(item.paidAt)) : '')}</td><td>${escapeHtml(item.supplierName ?? 'تاجر')}</td><td><span class="invoice-number-chip"><bdi dir="ltr">#${escapeHtml(item.invoiceNumber ?? '')}</bdi></span></td><td>${item.type === 'INITIAL' ? 'دفعة أولى' : item.type === 'REVERSAL' ? 'عكس دفعة' : 'قسط'}</td><td>${methodLabel(item.paymentMethod)}</td><td>${escapeHtml(item.actorName ?? 'المسؤول')}</td><td class="table-total">${money(item.amount)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-row">لا توجد مدفوعات للتجار خلال هذه الفترة.</div>'}
        ${(() => {
          const supLimit = report.pagination?.supplierLimit ?? report.pagination?.limit ?? 100;
          const supOffset = report.pagination?.supplierOffset ?? 0;
          const supTotal = report.pagination?.supplierPaymentsTotal ?? report.supplierPayments?.count ?? 0;
          const supPageCount = Math.max(1, Math.ceil(supTotal / supLimit));
          const supPageNum = Math.floor(supOffset / supLimit) + 1;
          return supPageCount > 1
            ? `<nav class="pl-pagination" aria-label="صفحات مدفوعات التجار"><button type="button" class="button button-secondary button-sm" data-pl-supplier-page="${Math.max(0, supOffset - supLimit)}" ${supOffset === 0 ? 'disabled' : ''}>السابق</button><span>صفحة ${supPageNum} من ${supPageCount}</span><button type="button" class="button button-secondary button-sm" data-pl-supplier-page="${supOffset + supLimit}" ${supPageNum >= supPageCount ? 'disabled' : ''}>التالي</button></nav>`
            : '';
        })()}
      </section>
    `;
  }

  return `
    <div class="page-heading-row">
      <div>
        <p class="page-lead">ملخص مباشر وواضح لأرباح المتجر بعد خصم تكلفة البضاعة والمصروفات، بدون أي تعقيد.</p>
      </div>
      <div class="table-actions-inline">
        <button type="button" class="button button-secondary" id="btn-open-trial-balance">
          ${icon('chart', 16)} ميزان المراجعة
        </button>
        <button type="button" class="button button-secondary" id="btn-open-journal-ledger">
          ${icon('box', 16)} دفتر القيود المحاسبية
        </button>
        <button type="button" class="button button-secondary" id="btn-pl-to-financial-map">
          ${icon('chart', 16)} المسار المالي
        </button>
      </div>
    </div>

    <section class="panel compact-filter-panel">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-12);flex-wrap:wrap;">
        <div class="quick-date-pills">
          <button type="button" class="date-preset-chip ${activePlRange === 'today' ? 'active' : ''}" data-pl-range="today">اليوم</button>
          <button type="button" class="date-preset-chip ${activePlRange === '7d' ? 'active' : ''}" data-pl-range="7d">آخر 7 أيام</button>
          <button type="button" class="date-preset-chip ${activePlRange === '30d' ? 'active' : ''}" data-pl-range="30d">آخر 30 يوم</button>
          <button type="button" class="date-preset-chip ${activePlRange === 'month' ? 'active' : ''}" data-pl-range="month">هذا الشهر</button>
          <button type="button" class="date-preset-chip ${activePlRange === 'year' ? 'active' : ''}" data-pl-range="year">هذا العام</button>
        </div>
        <form id="profit-loss-filter" style="display:flex;align-items:center;gap:var(--sp-8);flex-wrap:wrap;margin:0;">
          <label style="display:flex;align-items:center;gap:var(--sp-4);font-size:var(--fs-12);margin:0;font-weight:var(--fw-semibold);color:var(--ink);">من:
            <input id="report-from" type="date" value="${from}" required style="height:34px;padding:0 var(--sp-8);border-radius:var(--r-control);border:1px solid var(--line-strong);background:var(--surface);color:var(--ink);font-weight:var(--fw-semibold);">
          </label>
          <label style="display:flex;align-items:center;gap:var(--sp-4);font-size:var(--fs-12);margin:0;font-weight:var(--fw-semibold);color:var(--ink);">إلى:
            <input id="report-to" type="date" value="${to}" required style="height:34px;padding:0 var(--sp-8);border-radius:var(--r-control);border:1px solid var(--line-strong);background:var(--surface);color:var(--ink);font-weight:var(--fw-semibold);">
          </label>
          <button class="button button-primary button-sm" type="submit">تحديث</button>
        </form>
      </div>
    </section>

    <div id="pl-section-content">
      ${contentHtml || `<section class="panel products-panel">${renderTableSkeleton(6)}</section>`}
    </div>
  `;
}

function topProductsView() {
  const stats = state.productStats;
  const vendors = state.supplierStats;
  const today = localDateIso();
  const from = state.analyticsFrom ?? shiftIsoDays(today, -29);
  const to = state.analyticsTo ?? today;
  const activeAnalyticsRange = syncPresetWithDates(state.analyticsRange, from, to, ['7d', '30d', 'month', 'year'], null, '30d');
  const section = state.analyticsSection ?? 'all';
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const analyticsSections = [
    ['all', 'نظرة شاملة'],
    ['top_selling', 'الأكثر مبيعاً وربحية'],
    ['most_purchased', 'الأكثر طلباً من التجار'],
    ['sizes_colors', 'المقاسات والألوان'],
    ['inventory_health', 'المخزون والراكد'],
  ];

  const products = stats?.products ?? [];
  const mostPurchased = stats?.mostPurchasedProducts ?? [];
  const topSizes = stats?.topSizes ?? [];
  const topColors = stats?.topColors ?? [];
  const topVariants = stats?.topVariants ?? [];
  const maxSizeUnits = topSizes.reduce((max, s) => BigInt(s.unitsSold)> max ? BigInt(s.unitsSold) : max, 1n);
  const maxColorUnits = topColors.reduce((max, c) => BigInt(c.unitsSold)> max ? BigInt(c.unitsSold) : max, 1n);

  const catalogProducts = state.data.products.filter((p) => p.itemKind === 'PRODUCT' && p.isActive);
  const soldProductIds = new Set(Array.isArray(stats?.soldProductIds) ? stats.soldProductIds : products.filter((p) => BigInt(p.unitsSold) > 0n).map((p) => p.id));
  const dormantProducts = catalogProducts.filter((p) => !soldProductIds.has(p.id));
  let totalStockUnits = 0n;
  let totalStockCostMinor = 0n;
  let totalStockRetailMinor = 0n;
  for (const p of catalogProducts) {
    for (const v of p.variants.filter((item) => item.isActive)) {
      const q = BigInt(v.quantity);
      if (q> 0n) {
        totalStockUnits += q;
        if (v.wac) totalStockCostMinor += q * BigInt(v.wac.amount);
        totalStockRetailMinor += q * BigInt(v.price.amount);
      }
    }
  }
  if (state.data.capabilities.canViewCogs && state.data.inventoryBookValue) {
    totalStockCostMinor = BigInt(state.data.inventoryBookValue.amount);
  }
  const expectedStockProfitMinor = totalStockRetailMinor> totalStockCostMinor ? totalStockRetailMinor - totalStockCostMinor : 0n;

  const canViewCogs = Boolean(state.data.capabilities.canViewCogs);
  const totalSoldCount = Number(stats?.totalSoldProductsCount ?? products.length);
  const totalPurchasedCount = Number(stats?.totalPurchasedProductsCount ?? mostPurchased.length);
  const totalVariantsCount = Number(stats?.totalVariantsCount ?? topVariants.length);

  const mostPurchasedBlock = `
    <section class="panel panel-flat-table">
      <div class="panel-heading"><div><h3>أكثر الموديلات والمنتجات التي طلبناها من التجار وجاءت</h3></div><span class="status-pill status-complete"><bdi>${mostPurchased.length < totalPurchasedCount ? `${mostPurchased.length} من أصل ${totalPurchasedCount}` : totalPurchasedCount}</bdi> موديل وارد</span></div>
      ${mostPurchased.length ? `<div class="table-scroll"><table class="compact-table"><thead><tr><th class="num">#</th><th>الموديل / المنتج</th><th class="col-secondary">الكود</th><th class="num">المطلوب</th><th class="num col-secondary">مرتجع</th><th class="num">المستلم</th><th class="num col-secondary">الفواتير</th>${canViewCogs ? '<th class="table-total">متوسط التكلفة</th><th class="table-total">إجمالي الشراء</th>' : ''}</tr></thead><tbody>${mostPurchased.map((item, idx) => `<tr><td class="num"><bdi>${idx + 1}</bdi></td><td><strong>${escapeHtml(item.name)}</strong></td><td class="col-secondary"><span class="sku-code"><bdi>${escapeHtml(item.sku || '—')}</bdi></span></td><td class="num"><strong><bdi>${item.unitsOrdered}</bdi></strong></td><td class="num col-secondary"><bdi>${item.returnedUnits}</bdi></td><td class="num"><strong><bdi>${item.netUnitsReceived}</bdi></strong></td><td class="num col-secondary"><bdi>${item.invoiceCount}</bdi></td>${canViewCogs ? `<td class="table-total"><bdi>${money(item.avgUnitCost)}</bdi></td><td class="table-total"><bdi>${money(item.totalCost)}</bdi></td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty-row">لا توجد فواتير مشتريات مسجلة في هذه الفترة.</div>'}
    </section>`;

  const topSellingBlock = `
    <section class="panel panel-flat-table">
      <div class="panel-heading"><div><h3>الموديلات والمنتجات الأكثر مبيعًا وربحية</h3></div><span class="status-pill status-complete"><bdi>${products.length < totalSoldCount ? `${products.length} من أصل ${totalSoldCount}` : totalSoldCount}</bdi> موديل مباع</span></div>
      ${products.length ? `<div class="table-scroll"><table class="compact-table"><thead><tr><th class="num">#</th><th>الموديل</th><th class="col-secondary">الكود</th><th class="num">المباع</th><th class="num col-secondary">الفواتير</th><th class="table-total">المبيعات</th>${canViewCogs ? '<th class="table-total col-secondary">التكلفة</th><th class="table-total">الربح</th><th class="num">الهامش</th>' : ''}</tr></thead><tbody>${products.map((product, index) => `<tr><td class="num"><bdi>${index + 1}</bdi></td><td><strong>${escapeHtml(product.name)}</strong></td><td class="col-secondary"><span class="sku-code"><bdi>${escapeHtml(product.sku || '—')}</bdi></span></td><td class="num"><strong><bdi>${product.unitsSold}</bdi></strong></td><td class="num col-secondary"><bdi>${product.orderCount}</bdi></td><td class="table-total"><bdi>${money(product.netRevenue)}</bdi></td>${canViewCogs ? `<td class="table-total col-secondary"><bdi>${product.cogs && BigInt(product.cogs.amount)> 0n ? money(product.cogs) : '—'}</bdi></td><td class="table-total"><bdi>${product.grossProfit ? money(product.grossProfit) : '—'}</bdi></td><td class="num"><span class="kpi-tag ${product.marginPercent === null ? '' : Number(product.marginPercent)>= 25 ? 'kpi-tag-green' : 'kpi-tag-indigo'}"><bdi>${product.marginPercent === null ? '—' : `${escapeHtml(product.marginPercent)}%`}</bdi></span></td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty-row">لا توجد مبيعات في الفترة المحددة.</div>'}
    </section>`;

  const sizesColorsBlock = `
    <div class="analytics-two-col">
      <section class="panel compact-panel">
        <div class="panel-heading"><div><h3>أكثر المقاسات طلبًا ومبيعًا</h3><p>اعرف المقاسات السريعة اللي بتخلص أول بأول عند الطلب من التاجر</p></div></div>
        ${topSizes.length ? `<div class="stat-bars-stack analytics-scroll-box">${topSizes.map((item) => `<div class="stat-bar-row"><div class="stat-bar-label"><span>مقاس <strong>${escapeHtml(item.size)}</strong></span><strong>${item.unitsSold} قطعة</strong></div><div class="stat-bar-track"><i class="bar-fill-indigo" style="width:${Math.max(6, Number((BigInt(item.unitsSold) * 100n) / maxSizeUnits))}%"></i></div></div>`).join('')}</div>` : '<div class="empty-row">تظهر إحصائيات المقاسات فور بيع موديلات بمقاسات.</div>'}
      </section>
      <section class="panel compact-panel">
        <div class="panel-heading"><div><h3>أكثر الألوان طلبًا ومبيعًا</h3><p>الألوان الأكثر حركة وإقبالًا من العملاء</p></div></div>
        ${topColors.length ? `<div class="stat-bars-stack analytics-scroll-box">${topColors.map((item) => `<div class="stat-bar-row"><div class="stat-bar-label"><span>لون <strong>${escapeHtml(item.color)}</strong></span><strong>${item.unitsSold} قطعة</strong></div><div class="stat-bar-track"><i class="bar-fill-teal" style="width:${Math.max(6, Number((BigInt(item.unitsSold) * 100n) / maxColorUnits))}%"></i></div></div>`).join('')}</div>` : '<div class="empty-row">تظهر إحصائيات الألوان فور بيع موديلات بألوان.</div>'}
      </section>
    </div>
    ${topVariants.length ? `<section class="panel compact-panel"><div class="panel-heading"><div><h3>أعلى التركيبات (لون × مقاس) مبيعًا</h3><p>أكثر الألوان والمقاسات حركة بالقطعة وإجمالي المبيعات</p></div><span class="status-pill status-complete"><bdi>${Math.min(12, topVariants.length) < totalVariantsCount ? `${Math.min(12, topVariants.length)} من أصل ${totalVariantsCount}` : totalVariantsCount}</bdi> تركيبة</span></div><div class="table-scroll analytics-scroll-box"><table class="compact-table"><thead><tr><th>#</th><th>الموديل</th><th>اللون والمقاس</th><th>الكود</th><th>الكمية المباعة</th><th>إجمالي المبيعات</th></tr></thead><tbody>${topVariants.slice(0, 12).map((v, idx) => `<tr><td>${idx + 1}</td><td><strong>${escapeHtml(v.productName)}</strong></td><td><span class="model-chip model-chip-size">${escapeHtml(v.label)}</span></td><td><span class="sku-code">${escapeHtml(v.sku)}</span></td><td><strong>${v.unitsSold}</strong> قطعة</td><td class="table-total">${money(v.netRevenue)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}`;

  const suppliersBlock = state.data.capabilities.canViewAccounting ? `
    <section class="panel compact-panel">
      <div class="panel-heading"><div><h3>إحصائيات التجار والموردين والمسحوبات</h3><p>إجمالي الطلبات وعدد القطع والمسدد والمتبقي لكل تاجر في الفترة</p></div><span class="status-pill status-complete">${vendors?.suppliers?.length ?? 0} تاجر</span></div>
      ${vendors?.suppliers?.length ? `<div class="table-scroll analytics-scroll-box"><table class="compact-table"><thead><tr><th>#</th><th>اسم التاجر</th><th>عدد الفواتير</th><th>إجمالي القطع المطلوبة</th><th>إجمالي المشتريات</th><th>المدفوع</th><th>المرتجعات</th><th>الموقف المالي</th></tr></thead><tbody>${vendors.suppliers.map((s, idx) => { const openingDebtAmt = BigInt(s.openingDebt?.amount ?? '0'); const totalDueObj = s.totalBalanceDue ?? s.balanceDue; const totalDueAmt = BigInt(totalDueObj?.amount ?? '0'); return `<tr><td>${idx + 1}</td><td><strong>${escapeHtml(s.name)}</strong></td><td>${s.invoiceCount} فاتورة</td><td><strong>${s.unitsOrdered ?? '—'}</strong> قطعة</td><td class="table-total">${money(s.totalAmount)}</td><td class="table-total">${s.paidAmount ? money(s.paidAmount) : '—'}</td><td class="table-total">${s.returnedCredit ? money(s.returnedCredit) : '—'}</td><td>${totalDueAmt > 0n ? `<span class="status-pill status-low">متبقي للتاجر <bdi dir="ltr">${money(totalDueObj)}</bdi></span>` : totalDueAmt < 0n ? `<span class="status-pill status-complete">لصالح المحل +<bdi dir="ltr">${money({ ...totalDueObj, amount: (-totalDueAmt).toString() })}</bdi></span>` : '<span class="status-pill status-complete">مسدد</span>'}${openingDebtAmt > 0n ? `<br><small class="u-text-muted">يشمل مديونية افتتاحية: <bdi dir="ltr">${money(s.openingDebt)}</bdi></small>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty-row">لا توجد مشتريات مسجلة من التجار في هذه الفترة.</div>'}
      ${(vendors?.openingDebts?.suppliers?.length ?? 0) > 0 ? `<div class="callout-warning" style="margin-top:var(--sp-12);padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);font-size:var(--fs-13);"><strong>مديونية افتتاحية قائمة (${money(vendors.openingDebts.total)}):</strong> ${vendors.openingDebts.suppliers.map((od) => `${escapeHtml(od.name)} (<bdi dir="ltr">${money(od.remainingAmount)}</bdi>)`).join(' · ')}</div>` : ''}
    </section>` : '';

  const inventoryHealthBlock = `
    <section class="panel compact-panel">
      <div class="panel-heading"><div><h3>تقييم المخزون الحالي والأصناف الراكدة</h3><p>${canViewCogs ? 'القيمة المالية للبضاعة الموجودة على الرف والربح المتوقع منها + الموديلات التي لم تتحرك' : 'الكميات والقيمة البيعية للبضاعة الموجودة على الرف + الموديلات التي لم تتحرك'}</p></div></div>
      <div class="compact-kpi-grid">
        <article class="compact-kpi-card"><small>إجمالي القطع بالمخزن الآن</small><strong class="compact-kpi-value">${totalStockUnits} قطعة</strong><small>موزعة على ${catalogProducts.length} موديل أساسي</small></article>
        ${canViewCogs ? `<article class="compact-kpi-card"><small>تكلفة البضاعة الموجودة بالمخزن</small><strong class="compact-kpi-value">${money({ amount: totalStockCostMinor.toString(), currency, decimals })}</strong><small>بمتوسط سعر الشراء</small></article>` : ''}
        <article class="compact-kpi-card"><small>القيمة البيعية للبضاعة بالمخزن</small><strong class="compact-kpi-value">${money({ amount: totalStockRetailMinor.toString(), currency, decimals })}</strong>${canViewCogs ? `<small>ربح متوقع عند البيع: ${money({ amount: expectedStockProfitMinor.toString(), currency, decimals })}</small>` : '<small>حسب أسعار البيع الحالية</small>'}</article>
        <article class="compact-kpi-card"><small>موديلات راكدة (لم تُبع في الفترة)</small><strong class="compact-kpi-value">${dormantProducts.length} موديل</strong><small>موديلات بها نواقص: ${state.data.lowStock.length}</small></article>
      </div>
      ${dormantProducts.length ? `<p style="margin:var(--sp-12) 0 var(--sp-8);font-size:var(--fs-13);color:var(--muted);">عرض ${Math.min(10, dormantProducts.length)} من أصل ${dormantProducts.length} موديل راكد</p><div class="table-scroll analytics-scroll-box"><table class="compact-table"><thead><tr><th>الموديل الراكد في الفترة</th><th>كود الموديل</th><th>الرصيد الحالي بالمخزن</th><th>عدد المقاسات/الألوان</th></tr></thead><tbody>${dormantProducts.slice(0, 10).map((p) => { const activeVars = p.variants.filter((v) => v.isActive); const stock = activeVars.reduce((s, v) => s + BigInt(v.quantity), 0n); return `<tr><td><strong>${escapeHtml(p.name)}</strong></td><td><span class="sku-code">${escapeHtml(p.sku)}</span></td><td><strong>${stock}</strong> قطعة</td><td>${activeVars.length} تركيبة</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty-row">كل الموديلات المسجلة تحركت وحققت مبيعات في هذه الفترة!</div>'}
    </section>`;

  const selectedContent = section === 'most_purchased' ? mostPurchasedBlock
    : section === 'top_selling' ? topSellingBlock
    : section === 'sizes_colors' ? sizesColorsBlock
    : section === 'suppliers' ? suppliersBlock
    : section === 'inventory_health' ? inventoryHealthBlock
    : `${mostPurchasedBlock}${topSellingBlock}${sizesColorsBlock}${suppliersBlock}${inventoryHealthBlock}`;

  return `<div class="page-heading-row"><div><p class="page-lead">إحصائيات المبيعات، الأرباح، وحركة الموديلات والمقاسات الأكثر طلباً في المتجر.</p></div><button class="button button-secondary button-sm" data-page="reports">فتح الأرباح والخسائر ←</button></div>
    <section class="pro-filter-card">
      <div class="pro-filter-row pro-filter-row-presets">
        <div class="pro-filter-pills">
          <span class="pro-filter-label">
            ${icon('calendar', 15)} الفترة الزمنية:
          </span>
          <button type="button" class="pro-filter-pill ${activeAnalyticsRange === '7d' ? 'active' : ''}" data-analytics-range="7d">7 أيام</button>
          <button type="button" class="pro-filter-pill ${activeAnalyticsRange === '30d' ? 'active' : ''}" data-analytics-range="30d">30 يوم</button>
          <button type="button" class="pro-filter-pill ${activeAnalyticsRange === 'month' ? 'active' : ''}" data-analytics-range="month">هذا الشهر</button>
          <button type="button" class="pro-filter-pill ${activeAnalyticsRange === 'year' ? 'active' : ''}" data-analytics-range="year">السنة</button>
        </div>
        <form id="analytics-filter" class="pro-date-inputs">
          <div class="pro-input-wrap">
            <label>${icon('calendar', 14)} من:</label>
            <input name="from" id="analytics-from" type="date" value="${from}" required>
          </div>
          <div class="pro-input-wrap">
            <label>${icon('calendar', 14)} إلى:</label>
            <input name="to" id="analytics-to" type="date" value="${to}" required>
          </div>
          <button class="button button-primary button-sm" type="submit" style="height:38px;padding:0 var(--sp-16);">تطبيق</button>
        </form>
      </div>

      <div class="pro-filter-row pro-filter-row-split">
        <span class="pro-filter-label">
          ${icon('filter', 15)} القسم المعروض:
        </span>
        <div class="pro-filter-pills">
          ${analyticsSections.map(([id, label]) => `<button type="button" class="pro-filter-pill ${section === id ? 'active' : ''}" data-analytics-section="${id}">${label}</button>`).join('')}
        </div>
      </div>
    </section>

    ${!stats || !vendors ? `<section class="panel products-panel">${renderTableSkeleton(6)}</section>` : `
      <div class="inventory-summary">
        <article class="inventory-summary-card"><div><small>أكثر موديل طلبناه من التجار</small><strong>${stats.topPurchasedByUnits ? escapeHtml(stats.topPurchasedByUnits.name) : '—'}</strong><small>${stats.topPurchasedByUnits ? `طلبنا <bdi>${stats.topPurchasedByUnits.unitsOrdered}</bdi> قطعة` : 'لا توجد مشتريات'}</small></div></article>
        <article class="inventory-summary-card"><div><small>الأكثر مبيعًا للعملاء</small><strong>${stats.topByUnits ? escapeHtml(stats.topByUnits.name) : '—'}</strong><small>${stats.topByUnits ? `<bdi>${stats.topByUnits.unitsSold}</bdi> قطعة · <bdi>${money(stats.topByUnits.netRevenue)}</bdi>` : 'لا توجد مبيعات'}</small></div></article>
        <article class="inventory-summary-card"><div><small>الأعلى ربحية</small><strong>${stats.topByProfit ? escapeHtml(stats.topByProfit.name) : '—'}</strong><small>${stats.topByProfit ? `ربح <bdi>${money(stats.topByProfit.grossProfit)}</bdi> (<bdi>${stats.topByProfit.marginPercent}%</bdi>)` : 'غير متاح'}</small></div></article>
        <article class="inventory-summary-card"><div><small>أكثر مقاس مطلوب</small><strong>${topSizes[0] ? `مقاس <bdi>${escapeHtml(topSizes[0].size)}</bdi>` : '—'} ${topColors[0] ? `· ${escapeHtml(topColors[0].color)}` : ''}</strong><small>${topSizes[0] ? `<bdi>${topSizes[0].unitsSold}</bdi> قطعة` : 'بيانات المقاسات'}</small></div></article>
      </div>
      ${selectedContent}
      ${growthForecastWidget(state.growthForecast, currency)}
    `}`;
}
function formatCompactMajor(minorValue, decimals = 2) {
  const num = Number(minorValue || '0') / (10 ** decimals);
  if (!Number.isFinite(num) || num <= 0) return '0';
  if (num>= 1_000_000) return `${(num / 1_000_000).toFixed(num>= 10_000_000 ? 0 : 1)}M`;
  if (num>= 1_000) return `${(num / 1_000).toFixed(num>= 10_000 ? 0 : 1)}K`;
  return num < 100 && !Number.isInteger(num) ? num.toFixed(1).replace(/\.0$/, '') : String(Math.round(num));
}

function buildSmoothAreaPaths(points, baseY) {
  if (!points.length) return { line: '', area: '' };
  if (points.length === 1) {
    const p = points[0];
    return {
      line: `M ${p.x},${p.y} L ${p.x},${p.y}`,
      area: `M ${p.x},${baseY} L ${p.x},${p.y} Z`,
    };
  }
  let line = `M ${points[0].x.toFixed(2)},${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const midX = ((p0.x + p1.x) / 2).toFixed(2);
    line += ` C ${midX},${p0.y.toFixed(2)} ${midX},${p1.y.toFixed(2)} ${p1.x.toFixed(2)},${p1.y.toFixed(2)}`;
  }
  const first = points[0];
  const last = points[points.length - 1];
  const area = `${line} L ${last.x.toFixed(2)},${baseY.toFixed(2)} L ${first.x.toFixed(2)},${baseY.toFixed(2)} Z`;
  return { line, area };
}

function growthForecastWidget(forecast, currency) {
  if (state.growthForecastError) return renderInlineErrorState(state.growthForecastError, 'data-retry-growth');
  if (!forecast) return '';
  const decimals = currencyDecimals(currency);
  const format = (v) => money({ amount: v, currency, decimals });

  const { currentMonth, previousMonth, comparison, forecast: fc, monthlyHistory = [], selectedPeriod } = forecast;
  const isUp = comparison.isGrowth;
  const growthSign = comparison.growthPercent>= 0 ? '+' : '';
  const forecastSign = fc.forecastGrowthPercent>= 0 ? '+' : '';
  const isCurrentMonthView = selectedPeriod?.isCurrent !== false;

  const currentSysYear = new Date().getFullYear();
  state.growthSelectedYear = state.growthSelectedYear || (selectedPeriod?.year ?? currentSysYear);
  state.growthViewMode = state.growthViewMode || '6m';

  const historyYears = Array.from(new Set([
    currentSysYear - 1,
    currentSysYear,
    currentSysYear + 1,
    ...monthlyHistory.map((m) => m.year),
  ])).sort((a, b) => b - a);

  const chronologicalHistory = [...monthlyHistory].sort((a, b) => a.yearMonth.localeCompare(b.yearMonth));

  let chartMonths;
  if (state.growthViewMode === '3m') {
    chartMonths = chronologicalHistory.slice(-3);
  } else if (state.growthViewMode === '6m') {
    chartMonths = chronologicalHistory.slice(-6);
  } else {
    chartMonths = chronologicalHistory.filter((m) => m.year === Number(state.growthSelectedYear));
    if (!chartMonths.length) {
      const arMonthsNames = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
      chartMonths = arMonthsNames.map((name, i) => ({
        yearMonth: `${state.growthSelectedYear}-${String(i + 1).padStart(2, '0')}`,
        year: Number(state.growthSelectedYear),
        month: i + 1,
        name: `${name} ${state.growthSelectedYear}`,
        salesCount: 0,
        revenue: '0',
        profit: '0',
        dailyAverage: '0',
        growthPercent: 0,
        isGrowth: true,
        isCurrent: false,
        isSelected: false,
      }));
    }
  }

  let maxValMinor = 0n;
  for (const m of chartMonths) {
    const r = BigInt(m.revenue || '0');
    const p = BigInt(m.profit || '0');
    if (r> maxValMinor) maxValMinor = r;
    if (p> maxValMinor) maxValMinor = p;
  }
  const hasAnySales = maxValMinor> 0n;
  const scaleMax = hasAnySales ? Number(maxValMinor) : 100;

  // SVG plot coordinates inside 1000x210 canvas; points centered over each equal-width month column
  const svgW = 1000;
  const svgH = 210;
  const topPad = 18;
  const baseY = 192;
  const plotH = baseY - topPad;
  const count = Math.max(1, chartMonths.length);

  const salesPoints = [];
  const profitPoints = [];
  const colPositions = chartMonths.map((m, idx) => {
    const xPct = ((idx + 0.5) / count) * 100;
    const x = (xPct / 100) * svgW;
    const revNum = Math.max(0, Number(m.revenue || '0'));
    const profNum = Math.max(0, Number(m.profit || '0'));
    const salesY = hasAnySales ? baseY - ((revNum / scaleMax) * plotH) : baseY;
    const profitY = hasAnySales ? baseY - ((profNum / scaleMax) * plotH) : baseY;
    salesPoints.push({ x, y: salesY, xPct, yPct: (salesY / svgH) * 100 });
    profitPoints.push({ x, y: profitY, xPct, yPct: (profitY / svgH) * 100 });
    return { month: m, xPct, salesY, profitY, revNum, profNum };
  });

  const salesPath = buildSmoothAreaPaths(salesPoints, baseY);
  const profitPath = buildSmoothAreaPaths(profitPoints, baseY);

  const selectedChartMonth = chartMonths.find((m) => m.isSelected || (m.year === currentMonth.year && m.month === currentMonth.month))
    ?? chartMonths[chartMonths.length - 1]
    ?? currentMonth;
  const selRev = Number(selectedChartMonth?.revenue || '0');
  const selProfit = Number(selectedChartMonth?.profit || '0');
  const selMarginPct = selRev> 0 ? Math.max(0, Math.min(100, (selProfit / selRev) * 100)) : 0;

  const yTicks = [1, 0.66, 0.33, 0].map((ratio) => ({
    ratio,
    y: topPad + (1 - ratio) * plotH,
    label: hasAnySales ? formatCompactMajor(Math.round(scaleMax * ratio), decimals) : '0',
  }));

  // Monthly goal / comparison progress math (simple & transparent)
  const curRevMinor = BigInt(currentMonth.revenue || '0');
  const prevRevMinor = BigInt(previousMonth.revenue || '0');
  const curProfitMinor = BigInt(currentMonth.profit || '0');

  let progressPct;
  let progressLabel;
  let targetRefLabel;
  if (prevRevMinor> 0n) {
    progressPct = Number((curRevMinor * 100n) / prevRevMinor);
    progressLabel = `${progressPct}% من الشهر السابق`;
    targetRefLabel = `المرجع (${escapeHtml(previousMonth.name)})`;
  } else {
    const daysElapsed = Math.max(0, Number(currentMonth.daysElapsed || 0));
    const daysTotal = Math.max(1, Number(currentMonth.daysInMonth || 30));
    progressPct = isCurrentMonthView ? Math.round((daysElapsed * 100) / daysTotal) : (curRevMinor> 0n ? 100 : 0);
    progressLabel = isCurrentMonthView ? `يوم ${daysElapsed} من ${daysTotal}` : 'الشهر مكتمل';
    targetRefLabel = 'بداية جديدة (لا توجد مبيعات للشهر السابق)';
  }
  const progressBarWidth = Math.max(curRevMinor> 0n ? 4 : 0, Math.min(100, progressPct));

  const curMarginPct = curRevMinor> 0n
    ? Math.max(0, Math.min(100, Number((curProfitMinor * 1000n) / curRevMinor) / 10))
    : 0;

  return `
    <section class="panel compact-panel growth-pro-panel">
      <div class="growth-pro-header">
        <div>
          <h3 class="growth-pro-title">${icon('chart', 18)} تحليل النمو والتقدم الشهري</h3>
          <p class="growth-pro-sub">نظرة بسيطة وواضحة على مسار المبيعات والأرباح وتقدم الشهر الحالي.</p>
        </div>

        <div class="growth-pro-controls">
          <div class="pro-filter-pills" style="margin:0;">
            <button type="button" class="pro-filter-pill ${state.growthViewMode === '3m' ? 'active' : ''}" id="growth-view-3m">3 شهور</button>
            <button type="button" class="pro-filter-pill ${state.growthViewMode === '6m' ? 'active' : ''}" id="growth-view-6m">6 شهور</button>
            <button type="button" class="pro-filter-pill ${state.growthViewMode === 'year' ? 'active' : ''}" id="growth-view-year">السنة</button>
          </div>

          <select id="growth-year-select" class="growth-pro-select" aria-label="اختر السنة">
            ${historyYears.map((yr) => `
              <option value="${yr}" ${Number(state.growthSelectedYear) === yr ? 'selected' : ''}>${yr}</option>
            `).join('')}
          </select>

          <select id="growth-month-picker" class="growth-pro-select" aria-label="اختر الشهر">
            ${monthlyHistory.map((m) => `
              <option value="${m.yearMonth}" ${m.isSelected ? 'selected' : ''}>
                ${escapeHtml(m.name)}${m.isCurrent ? ' (الحالي)' : ''}
              </option>
            `).join('')}
          </select>
        </div>
      </div>

      <!-- شريط تركيز الشهر المحدد -->
      <div class="growth-spotlight-bar">
        <div class="growth-spotlight-item">
          <small>الشهر المعروض</small>
          <strong>${escapeHtml(selectedChartMonth?.name ?? currentMonth.name)}</strong>
        </div>
        <div class="growth-spotlight-item">
          <small>إجمالي المبيعات</small>
          <strong class="spot-indigo">${format(selectedChartMonth?.revenue ?? '0')}</strong>
        </div>
        <div class="growth-spotlight-item">
          <small>مجمل الربح (هامش ${selMarginPct.toFixed(0)}%)</small>
          <strong class="spot-green">${format(selectedChartMonth?.profit ?? '0')}</strong>
        </div>
        <div class="growth-spotlight-item">
          <small>الحركة اليومية</small>
          <strong>${selectedChartMonth?.salesCount ?? 0} فاتورة · ${format(selectedChartMonth?.dailyAverage ?? '0')}/يوم</strong>
        </div>
      </div>

      <!-- الرسم البياني الانسيابي الحديث -->
      <div class="growth-trend-card">
        <div class="growth-trend-legend">
          <div class="growth-legend-items">
            <span class="legend-item legend-sales"><span class="legend-dot legend-dot-sales"></span> المبيعات</span>
            <span class="legend-item legend-profit"><span class="legend-dot legend-dot-profit"></span> مجمل الربح</span>
          </div>
          <small class="legend-hint">اضغط على أي شهر بالأسفل لعرض أرقامه</small>
        </div>

        <div class="growth-svg-frame" dir="ltr">
          <div class="growth-y-axis">
            ${yTicks.map((t) => `<span>${t.label}</span>`).join('')}
          </div>

          <div class="growth-canvas-area">
            <svg class="growth-trend-svg" viewBox="0 0 ${svgW} ${svgH}" preserveAspectRatio="none" aria-hidden="true">
              ${yTicks.map((t) => `<line x1="0" y1="${t.y.toFixed(1)}" x2="${svgW}" y2="${t.y.toFixed(1)}" class="growth-grid-line" />`).join('')}

              ${colPositions.map((col) => {
                const active = col.month.yearMonth === selectedChartMonth?.yearMonth;
                return active ? `<line x1="${((col.xPct / 100) * svgW).toFixed(1)}" y1="${topPad}" x2="${((col.xPct / 100) * svgW).toFixed(1)}" y2="${baseY}" class="growth-active-guide" />` : '';
              }).join('')}

              ${hasAnySales ? `
                <path d="${salesPath.area}" class="growth-area-sales" />
                <path d="${profitPath.area}" class="growth-area-profit" />
                <path d="${salesPath.line}" class="growth-line-sales" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
                <path d="${profitPath.line}" class="growth-line-profit" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
              ` : `
                <line x1="0" y1="${baseY}" x2="${svgW}" y2="${baseY}" class="growth-baseline" vector-effect="non-scaling-stroke" />
              `}
            </svg>

            ${colPositions.map((col, idx) => {
              const active = col.month.yearMonth === selectedChartMonth?.yearMonth;
              const sDot = salesPoints[idx];
              const pDot = profitPoints[idx];
              return `
                <button type="button" class="growth-node-hit ${active ? 'is-active' : ''}" data-chart-ym="${col.month.yearMonth}" style="inset-inline-start:${col.xPct}%;" title="${escapeHtml(col.month.name)} — مبيعات: ${format(col.month.revenue)} | ربح: ${format(col.month.profit)}" aria-label="${escapeHtml(col.month.name)}">
                  <span class="growth-dot dot-sales ${active ? 'is-active' : ''}" style="top:${sDot.yPct}%;"></span>
                  <span class="growth-dot dot-profit ${active ? 'is-active' : ''}" style="top:${pDot.yPct}%;"></span>
                </button>
              `;
            }).join('')}

            ${!hasAnySales ? `<div class="growth-empty-badge">لا توجد مبيعات مسجلة في الشهور المعروضة</div>` : ''}
          </div>
        </div>

        <div class="growth-months-strip" dir="ltr" style="grid-template-columns:repeat(${count}, minmax(0, 1fr));">
          ${colPositions.map(({ month }) => {
            const active = month.yearMonth === selectedChartMonth?.yearMonth;
            return `
              <button type="button" class="growth-month-chip ${active ? 'is-active' : ''}" data-chart-ym="${month.yearMonth}">
                <strong>${escapeHtml(month.name.split(' ')[0])}</strong>
                <small>${formatCompactMajor(month.revenue, decimals)}</small>
              </button>
            `;
          }).join('')}
        </div>
      </div>

      <!-- بطاقات التقدم البسيطة والواضحة -->
      <div class="growth-progress-grid">
        <article class="growth-progress-card">
          <div class="growth-progress-top">
            <div>
              <small class="growth-progress-eyebrow">التقدم الشهري</small>
              <h4>${escapeHtml(currentMonth.name)}</h4>
            </div>
            <span class="status-pill ${isUp ? 'status-complete' : 'status-low'}">
              ${isUp ? 'نمو' : 'تراجع'} ${growthSign}${comparison.growthPercent}%
            </span>
          </div>

          <div class="growth-progress-meter">
            <div class="growth-progress-meter-head">
              <strong>${progressLabel}</strong>
              <small>${targetRefLabel}</small>
            </div>
            <div class="growth-progress-track">
              <div class="growth-progress-fill ${isUp ? 'fill-up' : 'fill-warn'}" style="width:${progressBarWidth}%;"></div>
            </div>
          </div>

          <div class="growth-mini-metrics">
            <div>
              <small>المحقق حالياً</small>
              <strong>${format(currentMonth.revenue)}</strong>
            </div>
            <div>
              <small>الشهر السابق</small>
              <strong>${format(previousMonth.revenue)}</strong>
            </div>
            <div>
              <small>${isCurrentMonthView ? 'توقع نهاية الشهر' : 'عدد الفواتير'}</small>
              <strong>${isCurrentMonthView ? format(currentMonth.projectedMonthEnd) : `${currentMonth.salesCount} فاتورة`}</strong>
            </div>
          </div>
        </article>

        <article class="growth-progress-card">
          <div class="growth-progress-top">
            <div>
              <small class="growth-progress-eyebrow">الربحية والتوقعات</small>
              <h4>${isCurrentMonthView ? `توقعات ${escapeHtml(fc.nextMonthName)}` : `خلاصة ${escapeHtml(currentMonth.name)}`}</h4>
            </div>
            <span class="status-pill status-complete">${isCurrentMonthView ? escapeHtml(fc.statusText) : 'مؤرشف'}</span>
          </div>

          <div class="growth-progress-meter">
            <div class="growth-progress-meter-head">
              <strong>هامش الربح: ${curMarginPct.toFixed(1)}%</strong>
              <small>صافي مجمل الربح ${format(currentMonth.profit)}</small>
            </div>
            <div class="growth-progress-track">
              <div class="growth-progress-fill fill-profit" style="width:${Math.max(curProfitMinor> 0n ? 4 : 0, Math.min(100, curMarginPct))}%;"></div>
            </div>
          </div>

          <div class="growth-mini-metrics">
            ${isCurrentMonthView ? `
              <div>
                <small>توقع ${escapeHtml(fc.nextMonthName)}</small>
                <strong style="color:var(--purple);">${format(fc.projectedRevenue)}</strong>
              </div>
              <div>
                <small>نسبة التغير المتوقعة</small>
                <strong>${forecastSign}${fc.forecastGrowthPercent}%</strong>
              </div>
              <div>
                <small>المطلوب يومياً</small>
                <strong>${format(fc.dailyExpectedPace)}/يوم</strong>
              </div>
            ` : `
              <div>
                <small>إجمالي المبيعات</small>
                <strong style="color:var(--purple);">${format(currentMonth.revenue)}</strong>
              </div>
              <div>
                <small>مجمل الربح</small>
                <strong>${format(currentMonth.profit)}</strong>
              </div>
              <div>
                <small>المتوسط اليومي</small>
                <strong>${format(currentMonth.dailyAverage)}/يوم</strong>
              </div>
            `}
          </div>
        </article>
      </div>
    </section>
  `;
}

async function loadGrowthForecast(year = null, month = null) {
  const storeId = state.data?.selectedStoreId;
  const query = new URLSearchParams({ storeId });
  if (year && month) {
    query.set('year', year);
    query.set('month', month);
  }
  const key = `${storeId}:${year || 'cur'}:${month || 'cur'}`;
  if (state.growthForecastKey === key && state.growthForecast) return state.growthForecast;
  try {
    state.growthForecastKey = key;
    state.growthForecastError = null;
    const result = await api(`/api/reports/growth-forecast?${query.toString()}`);
    state.growthForecast = result;
    render();
    return result;
  } catch (error) {
    state.growthForecastKey = null;
    state.growthForecast = null;
    state.growthForecastError = error?.message || 'تعذر تحميل تحليل النمو الشهري';
    toast(state.growthForecastError, 'error');
    render();
    return null;
  }
}

async function loadFinancialMap(preset = state.financialMapRange || 'today', options = {}) {
  const { append = false, offset = 0, customFrom = null, customTo = null } = options;
  const storeId = state.data?.selectedStoreId;
  const { from, to } = (customFrom && customTo)
    ? { from: customFrom, to: customTo }
    : computeHistoryPresetRange(preset, 'rolling7');

  const query = new URLSearchParams({
    storeId,
    tzOffset: String(new Date().getTimezoneOffset()),
    limit: '200',
    offset: String(offset),
  });
  if (from) query.set('from', from);
  if (to) query.set('to', to);

  const key = `${storeId}:${from}:${to}`;
  if (!append && offset === 0 && state.financialMapKey === key && state.financialMap && !state.financialMapError) return state.financialMap;

  try {
    state.financialMapKey = key;
    state.financialMapError = null;
    const result = await api(`/api/reports/financial-map?${query.toString()}`);
    if (!(customFrom && customTo)) state.financialMapRange = preset;
    if (append && state.financialMap) {
      state.financialMap = {
        ...result,
        timeline: [...(state.financialMap.timeline ?? []), ...(result.timeline ?? [])],
      };
    } else {
      state.financialMap = result;
    }
    render();
    return state.financialMap;
  } catch (e) {
    if (!append) {
      state.financialMapKey = null;
      state.financialMap = null;
      state.financialMapError = e?.message || 'تعذر تحميل المسار المالي';
    }
    toast(e.message, 'error');
    render();
    return null;
  }
}

function financialMapView() {
  const mapData = state.financialMap;
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const format = (value) => money({ amount: value, currency, decimals });

  if (state.financialMapError) {
    return renderInlineErrorState(state.financialMapError, 'data-retry-finmap');
  }
  if (!mapData) {
    void loadFinancialMap();
    return `<section class="panel products-panel">${renderTableSkeleton(6)}</section>`;
  }

  const { summary, timeline, range, pagination } = mapData;
  const totalEvents = pagination?.total ?? summary?.eventsCount ?? timeline.length;
  const fmFrom = range?.from ?? '';
  const fmTo = range?.to ?? '';
  const activePreset = syncPresetWithDates(state.financialMapRange, fmFrom, fmTo, ['all', 'today', 'week', 'month', 'year'], 'rolling7', 'all');

  return `
    <div class="page-heading-row">
      <div>
        <p class="page-lead">سجل الحركات المالية وحركة السيولة من الأحدث للأقدم.</p>
      </div>
      <div>
        <button type="button" class="button button-secondary button-sm" data-page="reports">تقرير الأرباح والخسائر</button>
      </div>
    </div>

    ${renderTreasuryOverviewPanel()}

    <section class="pro-filter-card">
      <div class="pro-filter-pills">
        <span class="pro-filter-label">
          ${icon('filter', 14)} الفترة:
        </span>
        <button type="button" class="pro-filter-pill ${activePreset === 'all' ? 'active' : ''}" data-fm-preset="all">الكل</button>
        <button type="button" class="pro-filter-pill ${activePreset === 'today' ? 'active' : ''}" data-fm-preset="today">اليوم</button>
        <button type="button" class="pro-filter-pill ${activePreset === 'week' ? 'active' : ''}" data-fm-preset="week">هذا الأسبوع</button>
        <button type="button" class="pro-filter-pill ${activePreset === 'month' ? 'active' : ''}" data-fm-preset="month">هذا الشهر</button>
        <button type="button" class="pro-filter-pill ${activePreset === 'year' ? 'active' : ''}" data-fm-preset="year">هذا العام</button>
      </div>
      <form id="fm-date-filter" class="pro-date-inputs">
        <div class="pro-input-wrap">
          <label>من:</label>
          <input type="date" name="from" value="${range?.from ?? ''}">
        </div>
        <div class="pro-input-wrap">
          <label>إلى:</label>
          <input type="date" name="to" value="${range?.to ?? ''}">
        </div>
        <button type="submit" class="button button-primary button-sm">تطبيق</button>
        ${fmFrom || fmTo ? '<button type="button" id="reset-fm-filter" class="text-action delete-expense-btn">مسح الفلتر</button>' : ''}
      </form>
    </section>

    <div class="compact-kpi-grid compact-kpi-grid-5 fm-card-grid">
      <div class="fm-kpi-card">
        <small>إجمالي المبيعات (الصافي +)</small>
        <strong class="text-green"><bdi>${format(summary.netSales ?? summary.totalSales)}</bdi></strong>
      </div>
      <div class="fm-kpi-card">
        <small>تكلفة البضاعة المباعة</small>
        <strong><bdi>${format(summary.totalCogs ?? '0')}</bdi></strong>
      </div>
      <div class="fm-kpi-card">
        <small>المصروفات المسددة (-)</small>
        <strong class="text-rose"><bdi>${format(summary.totalExpensesPaid)}</bdi></strong>
      </div>
      <div class="fm-kpi-card">
        <small>دفعات التجار (-)</small>
        <strong class="text-rose"><bdi>${format(summary.totalSupplierPaid)}</bdi></strong>
      </div>
      ${(() => {
        const cashMinor = BigInt(summary.netCashFlow ?? summary.realizedCashProfit ?? '0');
        const shiftVar = BigInt(summary.shiftCashVariance ?? '0');
        const isCashPositive = cashMinor>= 0n;
        return `
          <div class="fm-kpi-card fm-kpi-profit">
            <small>صافي المسار المالي (تدفق الفترة)</small>
            <strong class="${isCashPositive ? 'text-purple' : 'text-rose'}"><bdi>${format(summary.netCashFlow ?? summary.realizedCashProfit)}</bdi></strong>
            <small>${isCashPositive ? 'فائض حركة نقدية' : 'عجز نقدي'}${shiftVar !== 0n ? ' · يشمل تسوية الدرج' : ''}</small>
          </div>
        `;
      })()}
    </div>

    <section class="panel panel-flat-table">
      <div class="panel-heading">
        <div>
          <h3>المسار المالي خطوة بخطوة</h3>
          <p>عرض ${timeline.length} من أصل ${totalEvents} حركة مسجلة</p>
        </div>
      </div>

      ${timeline.length ? `
        <div class="table-scroll">
          <table class="compact-table fm-timeline-table">
            <thead>
              <tr>
                <th class="num">#</th>
                <th>نوع الحركة</th>
                <th>البيان والتفاصيل</th>
                <th class="col-secondary">التاريخ</th>
                <th class="col-secondary">الطرف / المسؤول</th>
                <th class="table-total">أثر الحركة</th>
                <th class="table-total">الرصيد بعد الحركة</th>
              </tr>
            </thead>
            <tbody>
              ${timeline.map((item, index) => {
                const formattedDate = formatDateTime(item.timestamp);
                const inAmt = BigInt(item.amountIn ?? '0');
                const outAmt = BigInt(item.amountOut ?? '0');
                let badgeClass = 'fm-transfer';
                let badgeIcon = '•';
                let flowColor = 'var(--muted)';
                let flowHtml = 'قيد / بدون كاش';

                if (item.type === 'SALE') {
                  badgeClass = 'fm-sale';
                  badgeIcon = '+';
                  flowColor = 'var(--success-ink)';
                  flowHtml = `<bdi dir="ltr" style="display:inline-block;">+${format(item.amountIn)}</bdi>`;
                } else if (item.type === 'SUPPLIER_PURCHASE') {
                  badgeClass = 'fm-purchase';
                  badgeIcon = '↓';
                  flowColor = 'var(--accent)';
                  flowHtml = `فاتورة <bdi dir="ltr" style="display:inline-block;">${format(item.billAmount ?? '0')}</bdi>`;
                } else if (item.type === 'SUPPLIER_PAYMENT') {
                  const isReversalIn = BigInt(item.amountIn || '0') > 0n;
                  badgeClass = isReversalIn ? 'fm-sale' : 'fm-supplier';
                  badgeIcon = isReversalIn ? '+' : '-';
                  flowColor = isReversalIn ? 'var(--success-ink)' : 'var(--danger-ink)';
                  flowHtml = `<bdi dir="ltr" style="display:inline-block;">${isReversalIn ? '+' : '-'}${format(isReversalIn ? item.amountIn : item.amountOut)}</bdi>`;
                } else if (item.type === 'SUPPLIER_RETURN') {
                  badgeClass = 'fm-purchase';
                  badgeIcon = '↺';
                  flowColor = 'var(--accent)';
                  flowHtml = 'تخفيض دين تاجر';
                } else if (item.type === 'SUPPLIER_REFUND') {
                  badgeClass = 'fm-sale';
                  badgeIcon = '+';
                  flowColor = 'var(--success-ink)';
                  flowHtml = `<bdi dir="ltr" style="display:inline-block;">+${format(item.amountIn)}</bdi>`;
                } else if (item.type === 'OPENING_BALANCE') {
                  const isNegativeOut = BigInt(item.amountOut || '0') > 0n;
                  badgeClass = isNegativeOut ? 'fm-expense' : 'fm-sale';
                  badgeIcon = isNegativeOut ? '-' : '+';
                  flowColor = isNegativeOut ? 'var(--danger-ink)' : 'var(--success-ink)';
                  flowHtml = `<bdi dir="ltr" style="display:inline-block;">${isNegativeOut ? '-' : '+'}${format(isNegativeOut ? item.amountOut : item.amountIn)}</bdi>`;
                } else if (item.type === 'EXPENSE') {
                  badgeClass = 'fm-expense';
                  badgeIcon = '-';
                  flowColor = 'var(--danger-ink)';
                  flowHtml = `<bdi dir="ltr" style="display:inline-block;">-${format(item.amountOut)}</bdi>`;
                } else if (item.type === 'CUSTOMER_RETURN') {
                  badgeClass = 'fm-return';
                  badgeIcon = '-';
                  flowColor = 'var(--danger-ink)';
                  flowHtml = `<bdi dir="ltr" style="display:inline-block;">-${format(item.amountOut)}</bdi>`;
                } else if (item.type === 'INVENTORY_EVENT') {
                  badgeClass = 'fm-inv';
                  badgeIcon = '−';
                  const costDelta = BigInt(item.nonCashCostImpact ?? '0');
                  flowColor = costDelta>= 0n ? 'var(--danger-ink)' : 'var(--success-ink)';
                  const absCost = costDelta>= 0n ? costDelta : -costDelta;
                  flowHtml = `مخزون: <bdi dir="ltr" style="display:inline-block;">${costDelta>= 0n ? '-' : '+'}${format(absCost.toString())}</bdi>`;
                } else if (item.type === 'SHIFT_CASH_ADJUSTMENT') {
                  if (inAmt> 0n) {
                    badgeClass = 'fm-surplus';
                    badgeIcon = '+';
                    flowColor = 'var(--success-ink)';
                    flowHtml = `<bdi dir="ltr" style="display:inline-block;">+${format(item.amountIn)}</bdi>`;
                  } else {
                    badgeClass = 'fm-shortage';
                    badgeIcon = '-';
                    flowColor = 'var(--danger-ink)';
                    flowHtml = `<bdi dir="ltr" style="display:inline-block;">-${format(item.amountOut)}</bdi>`;
                  }
                } else if (item.type === 'TREASURY_TRANSFER') {
                  badgeClass = 'fm-transfer';
                  badgeIcon = '⇄';
                  flowColor = 'var(--muted)';
                  flowHtml = 'تحويل داخلي (±0)';
                } else if (inAmt> 0n) {
                  badgeClass = 'fm-sale';
                  badgeIcon = '+';
                  flowColor = 'var(--success-ink)';
                  flowHtml = `<bdi dir="ltr" style="display:inline-block;">+${format(item.amountIn)}</bdi>`;
                } else if (outAmt> 0n) {
                  badgeClass = 'fm-return';
                  badgeIcon = '-';
                  flowColor = 'var(--danger-ink)';
                  flowHtml = `<bdi dir="ltr" style="display:inline-block;">-${format(item.amountOut)}</bdi>`;
                }

                return `
                  <tr>
                    <td class="num u-text-muted"><bdi>#${item.stepNumber ?? (totalEvents - index)}</bdi></td>
                    <td>
                      <span class="fm-badge ${badgeClass}">
                        <span>${badgeIcon}</span> ${escapeHtml(item.category)}
                      </span>
                    </td>
                    <td>
                      <strong>${escapeHtml(item.title)}</strong>${item.details ? ` <small>· ${escapeHtml(item.details)}</small>` : ''}
                    </td>
                    <td class="col-secondary u-fs-12 u-text-secondary">
                      <bdi>${formattedDate}</bdi>
                    </td>
                    <td class="col-secondary">
                      ${escapeHtml(item.party)}${item.actor ? `<br><small class="u-text-muted">${escapeHtml(item.actor)}</small>` : ''}
                    </td>
                    <td class="table-total">
                      <strong style="color:${flowColor};">${flowHtml}</strong>
                    </td>
                    <td class="table-total">
                      <span class="running-chip"><bdi>${format(item.runningCash)}</bdi></span>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
        ${pagination?.hasMore ? `
          <div style="text-align:center;margin-top:var(--sp-12);">
            <button type="button" id="load-more-fm-btn" class="button button-secondary">عرض المزيد من الحركات (${timeline.length} / ${totalEvents})</button>
          </div>
        ` : ''}
      ` : `
        <div class="empty-chart" style="padding:var(--sp-40) var(--sp-16);">
          <div class="empty-illustration">${icon('chart', 28)}</div>
          <strong>لا توجد حركات مالية في الفترة المحددة</strong>
          <p>سجل مبيعات أو مصروفات أو فواتير وسداد تجار لتظهر في المسار المالي.</p>
        </div>
      `}
    </section>
  `;
}

async function loadMonthlyDirectExpenses(storeId, year, month) {
  const days = new Date(year, month, 0).getDate();
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  const from = `${ym}-01`;
  const to = `${ym}-${String(days).padStart(2, '0')}`;
  const key = `${storeId}:${ym}`;
  if (state.monthlyDirectExpensesKey === key && !state.monthlyDirectExpensesError) return;
  state.monthlyDirectExpensesKey = key;
  state.monthlyDirectExpensesError = null;
  try {
    const res = await api(`/api/expenses?storeId=${encodeURIComponent(storeId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=200&offset=0`);
    state.monthlyDirectExpenses = res.payload.expenses ?? [];
    state.monthlyDirectExpensesTotal = Number(res.payload.total ?? state.monthlyDirectExpenses.length);
    state.monthlyDirectExpensesTotalAmount = res.payload.totalAmount?.amount ?? '0';
    render();
  } catch (error) {
    state.monthlyDirectExpensesKey = null;
    state.monthlyDirectExpenses = null;
    state.monthlyDirectExpensesTotal = 0;
    state.monthlyDirectExpensesTotalAmount = null;
    state.monthlyDirectExpensesError = error?.message || 'تعذر تحميل المصروفات المباشرة';
    toast(state.monthlyDirectExpensesError, 'error');
    render();
  }
}

function expensesView() {
  const items = state.data.monthlyExpenses ?? [];
  const period = state.data.monthlyPeriod || { year: new Date().getFullYear(), month: new Date().getMonth() + 1 };
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const format = (value) => money({ amount: value, currency, decimals });

  const currentYear = Number(period.year);
  const currentMonth = Number(period.month);
  const daysInMonth = new Date(currentYear, currentMonth, 0).getDate();
  const expectedExpensesKey = `${state.data.selectedStoreId}:${currentYear}-${String(currentMonth).padStart(2, '0')}`;
  if (state.monthlyDirectExpensesKey !== expectedExpensesKey && !state.monthlyDirectExpensesError) {
    void loadMonthlyDirectExpenses(state.data.selectedStoreId, currentYear, currentMonth);
  }
  const hasServerDirectExpenses = state.monthlyDirectExpensesKey === expectedExpensesKey && Array.isArray(state.monthlyDirectExpenses);
  const currentMonthExpenses = hasServerDirectExpenses ? state.monthlyDirectExpenses : [];
  const directExpensesTotalCount = hasServerDirectExpenses ? Number(state.monthlyDirectExpensesTotal ?? currentMonthExpenses.length) : 0;

  const arabicMonths = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
  ];
  const monthName = arabicMonths[currentMonth - 1] || `شهر ${currentMonth}`;

  // Month navigation calculation
  let prevYear = currentYear, prevMonth = currentMonth - 1;
  if (prevMonth < 1) { prevMonth = 12; prevYear -= 1; }
  let nextYear = currentYear, nextMonth = currentMonth + 1;
  if (nextMonth> 12) { nextMonth = 1; nextYear += 1; }

  const now = new Date();
  const isActualCurrentMonth = (currentYear === now.getFullYear() && currentMonth === (now.getMonth() + 1));

  // Available months list
  const availablePeriods = state.data.availableMonthlyPeriods || [];
  const allMonthsMap = new Map();
  allMonthsMap.set(`${currentYear}-${currentMonth}`, { year: currentYear, month: currentMonth });
  allMonthsMap.set(`${now.getFullYear()}-${now.getMonth() + 1}`, { year: now.getFullYear(), month: now.getMonth() + 1 });
  availablePeriods.forEach((p) => allMonthsMap.set(`${p.year}-${p.month}`, { year: Number(p.year), month: Number(p.month) }));
  for (let i = 1; i <= 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    allMonthsMap.set(`${d.getFullYear()}-${d.getMonth() + 1}`, { year: d.getFullYear(), month: d.getMonth() + 1 });
  }
  const sortedMonths = Array.from(allMonthsMap.values()).sort((a, b) => (b.year - a.year) || (b.month - a.month));

  const confirmed = items.filter((item) => item.actual);
  const due = confirmed.reduce((sum, item) => sum + BigInt(item.actual.remainingAmount.amount), 0n).toString();
  const accrued = confirmed.reduce((sum, item) => sum + BigInt(item.actual.amount.amount), 0n).toString();
  const totalPaid = confirmed.reduce((sum, item) => sum + BigInt(item.actual.paidAmount.amount), 0n).toString();
  const totalDirectExpenses = hasServerDirectExpenses ? String(state.monthlyDirectExpensesTotalAmount ?? '0') : null;

  return `
    <div class="page-heading-row">
      <div>
        <p class="page-lead">متابعة المصروفات اليومية والالتزامات الشهرية للفرع.</p>
      </div>
      <div class="expense-page-actions">
        <button type="button" class="button button-secondary button-sm" id="new-monthly-obligation">+ إضافة التزام (إيجار/مرتبات)</button>
        <button type="button" class="button button-primary button-sm" id="new-expense">+ إضافة مصروف (كهرباء/نثريات)</button>
      </div>
    </div>

    <!-- شريط أرشيف وتصفح الشهور -->
    <section class="expense-month-bar">
      <div class="expense-month-info">
        <span class="expense-month-icon">${icon('calendar', 20)}</span>
        <div class="expense-month-meta">
          <div class="u-flex">
            <strong class="u-fs-14">${monthName} <bdi>${currentYear}</bdi></strong>
            ${isActualCurrentMonth ? '<span class="status-pill status-complete expense-month-pill">الشهر الجاري</span>' : '<span class="status-pill status-low expense-month-pill">أرشيف سابق</span>'}
          </div>
        </div>
      </div>
      <div class="expense-month-controls">
        <div class="expense-stepper" role="group" aria-label="التنقل بين الشهور">
          <button type="button" class="expense-stepper-btn" id="btn-prev-month" data-year="${prevYear}" data-month="${prevMonth}">
            <span class="expense-chev-prev">${icon('chevron', 14)}</span>
            <span>السابق</span>
          </button>
          <select id="expense-month-picker" class="expense-month-select" aria-label="اختر الشهر">
            ${sortedMonths.map((p) => `
              <option value="${p.year}-${p.month}" ${p.year === currentYear && p.month === currentMonth ? 'selected' : ''}>
                ${arabicMonths[p.month - 1]} ${p.year}
              </option>
            `).join('')}
          </select>
          <button type="button" class="expense-stepper-btn" id="btn-next-month" data-year="${nextYear}" data-month="${nextMonth}">
            <span>التالي</span>
            <span class="expense-chev-next">${icon('chevron', 14)}</span>
          </button>
        </div>
        ${!isActualCurrentMonth ? `
          <button type="button" class="button button-secondary button-sm expense-current-btn" id="btn-current-month" data-year="${now.getFullYear()}" data-month="${now.getMonth() + 1}">
            العودة للشهر الحالي
          </button>
        ` : ''}
      </div>
    </section>

    <!-- ملخص أرقام الشهر -->
    <div class="inventory-summary expense-summary-grid">
      <div class="inventory-summary-card">
        <div><small>إجمالي الالتزامات الشهرية</small><strong><bdi>${format(accrued)}</bdi></strong></div>
      </div>
      <div class="inventory-summary-card">
        <div><small>المسدد من الالتزامات</small><strong class="expense-val-green"><bdi>${format(totalPaid)}</bdi></strong></div>
      </div>
      <div class="inventory-summary-card">
        <div><small>الباقي غير المسدد</small><strong class="${BigInt(due)> 0n ? 'expense-val-rose' : 'expense-val-green'}"><bdi>${format(due)}</bdi></strong></div>
      </div>
      <div class="inventory-summary-card">
        <div><small>المصروفات المباشرة المسجلة</small><strong class="key-figure"><bdi>${state.monthlyDirectExpensesError ? 'تعذر التحميل' : (totalDirectExpenses !== null ? format(totalDirectExpenses) : '…')}</bdi></strong></div>
      </div>
    </div>

    <!-- قائمة الالتزامات بنمط بطاقات التجار المصغرة -->
    <div class="expense-section-heading">
      <h3>الالتزامات الشهرية</h3>
    </div>

    ${items.length ? items.map((item) => {
      if (item.actual) {
        const actualAmountMinor = BigInt(item.actual.amount.amount);
        const remainingMinor = BigInt(item.actual.remainingAmount.amount);
        const dailyMinor = actualAmountMinor / BigInt(daysInMonth);
        const suggestedMinor = remainingMinor < dailyMinor ? remainingMinor : dailyMinor;
        const suggestedFormatted = decimalPrice({ amount: suggestedMinor.toString(), decimals });

        return `
          <details class="supplier-card" style="margin-bottom:var(--sp-12) !important;">
            <summary class="supplier-summary-bar" style="padding:var(--sp-12) var(--sp-16);">
              <div style="display:flex;align-items:center;gap:var(--sp-12);flex-wrap:wrap;">
                <span class="product-avatar" style="width:36px;height:36px;border-radius:var(--r-control);background:var(--purple-soft);color:var(--purple);font-size:var(--fs-14);font-weight:var(--fw-semibold);display:grid;place-items:center;">
                  ${escapeHtml(item.name.slice(0, 1))}
                </span>
                <div>
                  <h3 style="margin:0;font-size:var(--fs-14);font-weight:var(--fw-semibold);color:var(--ink);">${escapeHtml(item.name)}</h3>
                  <p style="margin:var(--sp-2) 0 0;font-size:var(--fs-12);color:var(--muted);">${escapeHtml(item.category)} · موعد الاستحقاق: يوم ${item.dueDay} في الشهر</p>
                </div>
                <div style="display:flex;align-items:center;gap:var(--sp-8);margin-inline-start:var(--sp-4);flex-wrap:wrap;">
                  <span class="purchase-meta-pill">القيمة الشهرية: <strong>${money(item.actual.amount)}</strong></span>
                  <span class="purchase-meta-pill" style="background:var(--green-soft);color:var(--green);border:1px solid var(--green);">المقسومة (اليوم): <strong>${suggestedFormatted} ${currency}</strong></span>
                  <span class="purchase-meta-pill" style="color:var(--success-ink);">مسدد: <strong>${money(item.actual.paidAmount)}</strong></span>
                  <span class="purchase-meta-pill" style="color:${remainingMinor> 0n ? 'var(--danger-ink)' : 'var(--success-ink)'};">متبقي: <strong>${money(item.actual.remainingAmount)}</strong></span>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:var(--sp-8);flex-wrap:wrap;">
                <button type="button" class="button button-secondary button-sm edit-obligation-btn" data-obligation="${item.id}">تعديل</button>
                ${remainingMinor> 0n ? `
                  <button type="button" class="button button-primary button-sm pay-monthly"
                          data-actual="${item.actual.id}"
                          data-remaining="${item.actual.remainingAmount.amount}"
                          data-daily="${suggestedFormatted}"
                          data-name="${escapeHtml(item.name)}"
                          style="font-size:var(--fs-12);padding:var(--sp-4) var(--sp-16);font-weight:var(--fw-semibold);">
                    سداد
                  </button>
                ` : `<span class="status-pill status-complete" style="font-size:var(--fs-12);padding:var(--sp-2) var(--sp-8);">✓ مسدد بالكامل</span>`}
                ${item.actual.payments.length ? `<span class="disclosure-chevron" aria-hidden="true">${icon('chevron', 14)}</span>` : ''}
              </div>
            </summary>
            ${item.actual.payments.length ? `
              <div class="obligation-payments-box">
                <div class="obligation-payments-head">
                  <span>سجل الدفعات المسددة لهذا الشهر (${item.actual.payments.length} دفعة):</span>
                  <span class="status-pill status-complete">${money(item.actual.paidAmount)} تم سداده</span>
                </div>
                <div class="obligation-payments-scroll">
                  ${item.actual.payments.map((p) => `
                    <div class="obligation-payment-row">
                      <div class="obligation-payment-info">
                        <span class="payment-badge-chip">${methodLabel(p.method)}</span>
                        <span style="color:var(--muted);">${formatDateInTz(p.paidAt, { year: 'numeric', month: 'numeric', day: 'numeric' })}</span>
                        ${p.referenceNumber ? `<span style="font-weight:var(--fw-semibold);color:var(--ink);">${escapeHtml(p.referenceNumber)}</span>` : ''}
                      </div>
                      <strong class="obligation-payment-amount">${money(p.amount)}</strong>
                    </div>
                  `).join('')}
                </div>
              </div>
            ` : ''}
          </details>
        `;
      }

      const pastAmountDec = item.suggestedPastAmount ? decimalPrice(item.suggestedPastAmount) : '';
      return `
        <details class="supplier-card" style="margin-bottom:var(--sp-12) !important;">
          <summary class="supplier-summary-bar" style="padding:var(--sp-12) var(--sp-16);">
            <div style="display:flex;align-items:center;gap:var(--sp-12);flex-wrap:wrap;">
              <span class="product-avatar" style="width:36px;height:36px;border-radius:var(--r-control);background:var(--purple-soft);color:var(--purple);font-size:var(--fs-14);font-weight:var(--fw-semibold);display:grid;place-items:center;">
                ${escapeHtml(item.name.slice(0, 1))}
              </span>
              <div>
                <h3 style="margin:0;font-size:var(--fs-14);font-weight:var(--fw-semibold);color:var(--ink);">${escapeHtml(item.name)}</h3>
                <p style="margin:var(--sp-2) 0 0;font-size:var(--fs-12);color:var(--muted);">${escapeHtml(item.category)} · موعد الاستحقاق: يوم ${item.dueDay} في الشهر</p>
              </div>
              <div style="display:flex;align-items:center;gap:var(--sp-8);margin-inline-start:var(--sp-4);flex-wrap:wrap;">
                <span class="purchase-meta-pill" style="color:var(--muted);">لم يتم تحديد قيمة شهر ${monthName}</span>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:var(--sp-8);flex-wrap:wrap;">
              <button type="button" class="button button-secondary button-sm edit-obligation-btn" data-obligation="${item.id}">تعديل</button>
              <button type="button" class="button button-primary button-sm confirm-monthly"
                      data-obligation="${item.id}"
                      data-name="${escapeHtml(item.name)}"
                      data-suggested="${pastAmountDec}"
                      style="font-size:var(--fs-12);padding:var(--sp-4) var(--sp-12);font-weight:var(--fw-semibold);">
                تحديد قيمة الشهر
              </button>
            </div>
          </summary>
        </details>
      `;
    }).join('') : `
      <div class="callout">
        <span><strong>الالتزامات الشهرية:</strong> لا توجد التزامات مسجلة بعد.</span>
        <span class="u-text-muted u-fs-12">استخدم «+ إضافة التزام» لتسجيل الإيجار أو المرتبات</span>
      </div>
    `}

    <!-- سجل المصروفات المباشرة (مثل الكهرباء والصيانة) -->
    <section class="panel compact-panel expense-direct-panel">
      <div class="panel-heading">
        <div>
          <h3>سجل المصروفات المباشرة لشهر ${monthName} (<bdi>${currentMonthExpenses.length < directExpensesTotalCount ? `عرض ${currentMonthExpenses.length} من أصل ${directExpensesTotalCount}` : directExpensesTotalCount}</bdi> مصروف)</h3>
        </div>
      </div>

      ${state.monthlyDirectExpensesError ? renderInlineErrorState(state.monthlyDirectExpensesError, 'data-retry-expenses') : (currentMonthExpenses.length ? `
        <div class="table-scroll">
          <table class="compact-table">
            <thead>
              <tr>
                <th>التاريخ</th>
                <th>التصنيف</th>
                <th>البيان والملاحظات</th>
                <th>طريقة الدفع</th>
                <th class="table-total">المبلغ</th>
                ${state.data.capabilities.canDeleteExpenses ? '<th class="cell-center">إجراء</th>' : ''}
              </tr>
            </thead>
            <tbody>
              ${currentMonthExpenses.map((expense) => `
                <tr>
                  <td><strong><bdi>${escapeHtml(expense.date)}</bdi></strong></td>
                  <td><span class="status-pill status-complete">${escapeHtml(expense.category)}</span></td>
                  <td><strong>${escapeHtml(expense.notes || 'مصروف مباشر')}</strong>${expense.referenceNumber ? ` · <span class="sku-code"><bdi>${escapeHtml(expense.referenceNumber)}</bdi></span>` : ''}</td>
                  <td>${methodLabel(expense.paymentMethod)}</td>
                  <td class="table-total expense-table-amount"><bdi>${money(expense.amount)}</bdi></td>
                  ${state.data.capabilities.canDeleteExpenses ? `<td class="cell-center"><div class="table-actions-inline"><button type="button" class="text-action edit-expense-btn" data-edit-expense="${expense.id}">تعديل</button><button type="button" class="text-action delete-expense-btn" data-delete-expense="${expense.id}" aria-label="حذف مصروف ${escapeHtml(expense.notes || expense.category)}">حذف</button></div></td>` : ''}
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : `
        <div class="state-block">
          <strong>لا توجد مصروفات مباشرة مسجلة في شهر ${monthName}</strong>
          <p>اضغط على «+ إضافة مصروف» لتسجيل فاتورة كهرباء أو صيانة.</p>
        </div>
      `)}
    </section>
  `;
}

function minorToDecimalInput(minor, decimals) {
  const n = BigInt(minor ?? 0);
  const abs = n < 0n ? -n : n;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function computePosCartState() {
  const currency = state.data?.company?.currency ?? 'EGP';
  const decimals = state.cart[0]?.price.decimals ?? currencyDecimals(currency);
  let subtotalMinor = 0n;
  const qtyErrors = [];
  let totalPieces = 0n;

  for (const item of state.cart) {
    const raw = normalizeLocalizedNumberInput(item.rawQuantity !== undefined ? item.rawQuantity : item.quantity);
    if (/^\d{12,14}$/.test(raw)) {
      qtyErrors.push('تم مسح باركود بالخطأ داخل حقل الكمية — استخدم خانة البحث لقراءة الباركود');
      continue;
    }
    if (!/^[1-9]\d{0,5}$/.test(raw)) {
      qtyErrors.push(`كمية الصنف "${item.name}" غير صالحة (أدخل رقماً صحيحاً أكبر من صفر بدون كسور أو رموز)`);
      continue;
    }
    const qBig = BigInt(raw);
    if (item.stockTracked && qBig> BigInt(item.available)) {
      qtyErrors.push(`الكمية المطلوبة من "${item.name}" (${raw}) أكبر من الرصيد المتاح (${item.available})`);
      continue;
    }
    totalPieces += qBig;
    subtotalMinor += BigInt(item.price.amount) * qBig;
  }

  let discountMinor = 0n;
  let discountError = '';
  const rawDisc = normalizeLocalizedNumberInput(state.cartDiscountRaw);
  if (rawDisc && state.cart.length> 0 && state.data?.capabilities?.canDiscount) {
    if (/^\d{12,14}$/.test(rawDisc)) {
      discountError = 'يبدو أنه تم مسح باركود بالخطأ داخل حقل الخصم — يرجى المسح في خانة البحث';
    } else {
      try {
        discountMinor = BigInt(toMinor(rawDisc, decimals));
        if (discountMinor < 0n) discountError = 'الخصم لا يمكن أن يكون سالباً';
        else if (discountMinor>= subtotalMinor && subtotalMinor> 0n) discountError = 'الخصم يجب أن يكون أقل من إجمالي الفاتورة';
      } catch (err) {
        discountError = err.message || 'قيمة الخصم غير صالحة';
      }
    }
  } else if (rawDisc && state.cart.length> 0 && !state.data?.capabilities?.canDiscount) {
    discountError = 'غير مصرح بتطبيق خصم على الفاتورة';
  }

  const totalMinor = subtotalMinor> discountMinor ? subtotalMinor - discountMinor : 0n;
  let splitCashMinor = 0n;
  let splitElectronicMinor = 0n;
  let splitError = '';

  if (state.paymentMethod === 'SPLIT' && state.cart.length> 0 && totalMinor> 0n && !qtyErrors.length && !discountError) {
    try {
      if (state.splitLastEdited === 'electronic') {
        const rawElec = normalizeLocalizedNumberInput(state.splitElectronicRaw);
        if (!rawElec) throw new Error('أدخل قيمة الدفع الإلكتروني');
        splitElectronicMinor = BigInt(toMinor(rawElec, decimals));
        if (splitElectronicMinor <= 0n) throw new Error('المبلغ الإلكتروني في الدفع المجزأ يجب أن يكون أكبر من صفر');
        if (splitElectronicMinor>= totalMinor) throw new Error('المبلغ الإلكتروني يجب أن يكون أقل من صافي الفاتورة');
        splitCashMinor = totalMinor - splitElectronicMinor;
      } else {
        const rawCash = normalizeLocalizedNumberInput(state.splitCashRaw);
        if (!rawCash) throw new Error('أدخل قيمة الدفع النقدي');
        splitCashMinor = BigInt(toMinor(rawCash, decimals));
        if (splitCashMinor <= 0n) throw new Error('المبلغ النقدي في الدفع المجزأ يجب أن يكون أكبر من صفر');
        if (splitCashMinor>= totalMinor) throw new Error('المبلغ النقدي يجب أن يكون أقل من صافي الفاتورة');
        splitElectronicMinor = totalMinor - splitCashMinor;
      }
    } catch (err) {
      splitError = err.message || 'توزيع الدفع المجزأ غير صالح';
    }
  }

  const errorMessage = qtyErrors[0] || discountError || splitError || '';
  return {
    currency,
    decimals,
    subtotalMinor,
    discountMinor,
    totalMinor,
    totalPieces,
    splitCashMinor,
    splitElectronicMinor,
    errorMessage,
    hasError: Boolean(errorMessage),
  };
}

function posView() {
  const selectedCategory = state.posCategory ?? null;
  const query = state.query.trim().toLowerCase();
  const products = state.data.products
    .filter((product) => product.isActive)
    .filter((product) => !selectedCategory || product.categoryId === selectedCategory)
    .map((product) => ({ ...product, matrix: extractProductMatrix(product), variants: product.variants.filter((variant) => variant.isActive) }))
    .filter((product) => product.variants.length && (!query || `${product.name} ${product.sku} ${product.brand ?? ''} ${product.variants.map((variant) => `${variant.sku} ${variant.barcode ?? ''} ${Object.values(variant.attributes ?? {}).join(' ')}`).join(' ')}`.toLowerCase().includes(query)));
  const cartState = computePosCartState();
  const { currency, decimals, subtotalMinor, discountMinor, totalMinor, totalPieces, errorMessage, hasError } = cartState;
  const total = { amount: totalMinor.toString(), currency, decimals };
  const discountMoneyObj = { amount: discountMinor.toString(), currency, decimals };
  const activeShift = state.data.activeShift;
  const mustStartShift = !activeShift;
  const canDiscount = Boolean(state.data.capabilities?.canDiscount);
  const shiftBanner = activeShift ? `
    <div class="pos-shift-banner pos-shift-banner-active">
      <div class="pos-shift-meta">
        <span class="pos-shift-dot pos-shift-dot-active"></span>
        <div>
          <span>الشيفت نشطة: <strong><bdi>${escapeHtml(activeShift.shiftNumber)}</bdi></strong></span>
          <small class="u-text-muted"> · بدأت <bdi>${formatTimeInTz(activeShift.startedAt)}</bdi></small>
        </div>
      </div>
      <div class="table-actions-inline">
        ${canPerformCashDrop() ? '<button type="button" id="pos-cash-drop-btn" class="button button-secondary button-sm" data-cash-drop>سحب للخزينة</button>' : ''}
        <button type="button" id="pos-end-shift-now-btn" class="button button-secondary button-sm shift-end-cta">
          إنهاء الشيفت
        </button>
      </div>
    </div>
  ` : `
    <div class="pos-shift-banner pos-shift-banner-inactive">
      <div class="pos-shift-meta">
        <span class="pos-shift-dot pos-shift-dot-inactive"></span>
        <div>
          <strong>لم يبدأ الشيفت بعد</strong>
          <span> · ${mustStartShift ? 'افتح الشيفت لتفعيل البيع' : 'أدخل عهدة البداية لتفعيل الكاشير'}</span>
        </div>
      </div>
      <button type="button" id="pos-start-shift-now-btn" class="button button-primary button-sm shift-start-cta">
        ${icon('play', 15)}<span>بدء الشيفت</span>
      </button>
    </div>
  `;
  const productByVariantId = new Map();
  for (const prod of state.data.products ?? []) {
    for (const v of prod.variants ?? []) productByVariantId.set(v.id, prod);
  }
  const isCheckoutLocked = Boolean(state.pendingCheckout);
  const pendingBanner = isCheckoutLocked ? `
    <div id="pending-checkout-banner" role="alert" style="margin-bottom:var(--sp-12);padding:var(--sp-12);border-radius:var(--r-control);background:var(--warning-tint);border:1px solid var(--warning);color:var(--ink);">
      <strong style="display:block;font-size:var(--fs-13);color:var(--warning-ink);margin-bottom:var(--sp-4);">توجد فاتورة بيع معلّقة لم يتأكد حفظها</strong>
      <p style="margin:0 0 var(--sp-8);font-size:var(--fs-12);color:var(--ink-soft);">السلة مقفولة لمنع تكرار الفاتورة. أعد المحاولة أو راجع سجل المبيعات قبل المسح.</p>
      ${state.pendingCheckout.lastError ? `<div style="font-size:var(--fs-12);color:var(--danger-ink);margin-bottom:var(--sp-8);font-weight:var(--fw-semibold);">${escapeHtml(state.pendingCheckout.lastError)}</div>` : ''}
      <div style="display:flex;gap:var(--sp-8);flex-wrap:wrap;">
        <button type="button" id="retry-pending-checkout-btn" class="button button-primary button-sm" ${state.isSaving ? 'disabled' : ''}>${state.isSaving ? 'جاري إعادة المحاولة...' : 'إعادة محاولة الحفظ'}</button>
        <button type="button" id="discard-pending-checkout-btn" class="button button-secondary button-sm" ${state.isSaving ? 'disabled' : ''}>تجاهل بعد مراجعة الفواتير</button>
      </div>
    </div>
  ` : '';
  const splitPanel = state.paymentMethod === 'SPLIT' && state.cart.length ? `
    <div id="pos-split-panel" style="margin-bottom:var(--sp-12);padding:var(--sp-8);border-radius:var(--r-control);background:var(--surface-soft);border:1px solid var(--line);display:grid;gap:var(--sp-8);">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-8);">
        <label style="font-size:var(--fs-12);font-weight:var(--fw-semibold);display:grid;gap:var(--sp-4);">نقدي (${currency})
          <input type="text" id="pos-split-cash" inputmode="decimal" value="${escapeHtml(state.splitCashRaw)}" ${isCheckoutLocked || mustStartShift ? 'disabled' : ''} style="height:34px;border:1px solid var(--line);border-radius:var(--r-control);padding:0 var(--sp-8);background:var(--surface);color:var(--ink);font-weight:var(--fw-semibold);">
        </label>
        <label style="font-size:var(--fs-12);font-weight:var(--fw-semibold);display:grid;gap:var(--sp-4);">إلكتروني (${currency})
          <input type="text" id="pos-split-electronic" inputmode="decimal" value="${escapeHtml(state.splitElectronicRaw)}" ${isCheckoutLocked || mustStartShift ? 'disabled' : ''} style="height:34px;border:1px solid var(--line);border-radius:var(--r-control);padding:0 var(--sp-8);background:var(--surface);color:var(--ink);font-weight:var(--fw-semibold);">
        </label>
      </div>
      <label style="font-size:var(--fs-12);font-weight:var(--fw-semibold);display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);"><span>قناة التحصيل الإلكتروني</span>
        <select id="pos-split-elec-method" ${isCheckoutLocked || mustStartShift ? 'disabled' : ''} style="height:32px;border:1px solid var(--line);border-radius:var(--r-control);padding:0 var(--sp-8);background:var(--surface);color:var(--ink);font-weight:var(--fw-semibold);">
          <option value="CARD" ${state.splitElectronicMethod === 'CARD' ? 'selected' : ''}>بطاقة</option>
          <option value="MOBILE" ${state.splitElectronicMethod === 'MOBILE' ? 'selected' : ''}>محفظة إلكترونية</option>
        </select>
      </label>
    </div>
  ` : '';
  return `<div class="pos-layout"><section class="pos-catalog">${shiftBanner}<div class="pos-filter-sticky"><label class="pos-search">${icon('search', 18)}<input id="pos-search" placeholder="${mustStartShift ? 'ابدأ الشيفت أولاً' : 'بحث بالاسم أو الكود أو الباركود'}" value="${escapeHtml(state.query)}" ${(mustStartShift || isCheckoutLocked) ? 'disabled' : 'autofocus'}><kbd><bdi>Enter</bdi></kbd></label><div class="pos-category-row"><button type="button" class="category-chip ${!selectedCategory ? 'active' : ''}" data-pos-cat="" ${isCheckoutLocked ? 'disabled' : ''}>الكل <span>${state.data.products.filter((p) => p.isActive).length}</span></button>${state.data.categories.map((category) => { const count = state.data.products.filter((p) => p.isActive && p.categoryId === category.id).length; return `<button type="button" class="category-chip ${selectedCategory === category.id ? 'active' : ''}" data-pos-cat="${category.id}" ${isCheckoutLocked ? 'disabled' : ''}>${escapeHtml(category.name)} <span>${count}</span></button>`; }).join('')}</div></div><div class="pos-products">${products.map((product, index) => { const stock = product.variants.reduce((sum, variant) => sum + BigInt(variant.quantity), 0n); const pricingSummary = summarizeProductPricing(product); const price = pricingSummary.labelText; const subMeta = product.matrix.isMatrix ? `${product.matrix.rawColors.length ? `${product.matrix.rawColors.length} لون` : ''}${product.matrix.rawColors.length && product.matrix.rawSizes.length ? ' · ' : ''}${product.matrix.sizeRangeLabel}` : `${product.variants.length} نسخة`; return `<button class="pos-product-card" data-pick-product="${product.id}" ${(mustStartShift || isCheckoutLocked || (product.itemKind === 'PRODUCT' && stock <= 0n)) ? 'disabled' : ''}><span class="pos-product-art ${product.imagePath ? 'has-image' : `art-${index % 6}`}">${product.imagePath ? renderProductThumb(product, '', 'pos-product-thumb') : icon('box', 22)}</span><span class="pos-product-info"><strong>${escapeHtml(product.name)}</strong><small><bdi>${escapeHtml(product.sku)}</bdi> · ${escapeHtml(subMeta)} · ${product.itemKind === 'SERVICE' ? 'خدمة' : `${stock} متاح`}</small><b><bdi>${escapeHtml(price)}</bdi></b></span><span class="add-product-mark">${icon('plus', 16)}</span></button>`; }).join('') || `<div class="pos-no-products"><strong>${state.data.products.length ? 'لا توجد أصناف مطابقة للبحث' : 'لا توجد منتجات مسجلة'}</strong><p>${state.data.products.length ? 'جرّب كلمة بحث أخرى أو اختر تصنيفًا مختلفًا.' : 'يضيف المدير المنتجات عند تسجيل فاتورة شراء من صفحة التجار.'}</p></div>`}</div></section><aside class="cart-panel"><div class="cart-header"><h3>الفاتورة الحالية</h3><button id="clear-cart" class="text-action" ${(state.cart.length && !isCheckoutLocked) ? '' : 'disabled'}>مسح الكل</button></div>${pendingBanner}<div class="cart-store-name">${icon('store', 16)} ${escapeHtml(state.data.stores.find((store) => store.id === state.data.selectedStoreId)?.name ?? '')}<span class="live-dot"></span></div><div class="cart-items" id="cart-items">${mustStartShift ? `<div class="cart-empty"><span class="cart-empty-icon cart-empty-icon-shift">${icon('clock', 20)}</span><strong>الشيفت غير مفتوحة</strong><p>افتح الشيفت واستلم الدرج لتسجيل المبيعات.</p><button type="button" id="cart-start-shift-btn" class="button button-primary button-sm shift-start-cta">${icon('play', 15)}<span>بدء الشيفت</span></button></div>` : state.cart.length ? state.cart.map((item) => { const matchedProd = productByVariantId.get(item.variantId); const valAttr = item.rawQuantity !== undefined ? item.rawQuantity : String(item.quantity); const normalizedLineQty = normalizeLocalizedNumberInput(valAttr); const lineTotalMinor = (/^[1-9]\d{0,5}$/.test(normalizedLineQty)) ? (BigInt(item.price.amount) * BigInt(normalizedLineQty)).toString() : '0'; return `<div class="cart-line"><div class="cart-line-main"><span class="cart-line-art ${matchedProd?.imagePath ? 'has-image' : ''}">${matchedProd?.imagePath ? renderProductThumb(matchedProd, icon('box', 16), 'cart-line-thumb') : icon('box', 16)}</span><div><strong>${escapeHtml(item.name)}</strong><small><bdi>${money(item.price)}</bdi> × <bdi>${item.quantity}</bdi></small></div><button class="remove-line" data-remove="${item.variantId}" aria-label="حذف" ${isCheckoutLocked ? 'disabled' : ''}>×</button></div><div class="cart-line-bottom"><div class="quantity-control"><button type="button" aria-label="إنقاص الكمية" data-qty="${item.variantId}" data-delta="-1" ${isCheckoutLocked ? 'disabled' : ''}>−</button><input type="text" inputmode="numeric" class="cart-qty-input" data-qty-input="${item.variantId}" aria-label="كمية ${escapeHtml(item.name)}" value="${escapeHtml(valAttr)}" ${isCheckoutLocked ? 'disabled' : ''}><button type="button" aria-label="زيادة الكمية" data-qty="${item.variantId}" data-delta="1" ${isCheckoutLocked ? 'disabled' : ''}>+</button></div><strong data-line-total="${item.variantId}"><bdi>${money({ ...item.price, amount: lineTotalMinor })}</bdi></strong></div></div>`; }).join('') : `<div class="cart-empty"><span class="cart-empty-icon">${icon('bag', 20)}</span><strong>الفاتورة فارغة</strong><p>اختر منتجًا من القائمة أو امسح الباركود للإضافة.</p></div>`}</div><div class="cart-footer"><div class="cart-totals"><div><span>عدد القطع</span><strong id="pos-total-pieces"><bdi>${totalPieces.toString()}</bdi></strong></div><div><span>الإجمالي الفرعي</span><strong id="pos-subtotal-summary"><bdi>${money({ amount: subtotalMinor.toString(), currency, decimals })}</bdi></strong></div>${canDiscount ? `<div><span>خصم الفاتورة (<bdi>${currency}</bdi>)</span><input type="text" id="pos-discount-input" inputmode="decimal" aria-label="خصم الفاتورة" placeholder="0.00" value="${escapeHtml(state.cartDiscountRaw)}" ${(!mustStartShift && state.cart.length && !isCheckoutLocked) ? '' : 'disabled'}></div>` : `<div><span>الخصم</span><strong id="pos-discount-summary"><bdi>${money(discountMoneyObj)}</bdi></strong></div>`}<div class="cart-grand-total"><span>الإجمالي المستحق</span><strong id="pos-grand-total"><bdi>${money(total)}</bdi></strong></div></div><div id="pos-input-error" role="alert" class="callout callout-danger" ${hasError ? '' : 'hidden'}>${escapeHtml(errorMessage)}</div><div class="payment-heading"><span>طريقة الدفع</span></div><div class="payment-methods">${[['CASH', 'نقدي'], ['CARD', 'بطاقة'], ['MOBILE', 'محفظة'], ['SPLIT', 'دفع مجزأ']].map(([method, label]) => `<button class="payment-method ${state.paymentMethod === method ? 'selected' : ''}" data-method="${method}" ${(mustStartShift || isCheckoutLocked) ? 'disabled' : ''}>${label}</button>`).join('')}</div>${splitPanel}<button id="checkout-button" class="button button-primary checkout-button ${mustStartShift ? 'checkout-button-locked' : ''}" ${(!mustStartShift && !isCheckoutLocked && state.cart.length && !state.isSaving && !hasError) ? '' : 'disabled'}><span>${mustStartShift ? 'ابدأ الشيفت أولاً' : isCheckoutLocked ? 'بانتظار العملية المعلقة' : 'إتمام البيع'}</span><strong><bdi>${money(total)}</bdi></strong></button></div></aside></div>`;
}

function willBankTransferOverdraw(outflowMinor, existingBankOutflowMinor = 0n) {
  const rawBank = state.data?.treasuryBalances?.bank?.amount;
  if (rawBank === undefined || rawBank === null) return false;
  const bankMinor = BigInt(String(rawBank));
  const netOutflow = BigInt(outflowMinor ?? '0') - BigInt(existingBankOutflowMinor ?? '0');
  return netOutflow> 0n && (bankMinor - netOutflow) < 0n;
}

async function confirmBankTransferIfInsufficient(paymentMethod, outflowMinor, existingBankOutflowMinor = 0n) {
  if (paymentMethod !== 'BANK_TRANSFER') return true;
  if (!willBankTransferOverdraw(outflowMinor, existingBankOutflowMinor)) return true;
  const accepted = await showConfirmModal({
    title: 'تحذير رصيد البنك',
    message: 'رصيد البنك مش كافي. تكمل؟',
    confirmText: 'كمّل',
    cancelText: 'إلغاء',
    danger: true,
  });
  return accepted ? 'confirmed' : false;
}

function supplierModal(html, formId, endpoint, convert = (data) => data, successMessage = 'تم حفظ الحركة في سجل التاجر', method = 'POST', options = {}) {
  const root = getModalRoot();
  const isPayment = formId === 'monthly-payment-form' || formId === 'purchase-payment-form';
  const submitText = isPayment ? 'تأكيد السداد' : 'حفظ';
  const modalTitles = {
    'supplier-form': 'إضافة تاجر',
    'edit-supplier-form': 'تعديل بيانات التاجر',
    'purchase-form': 'تسجيل فاتورة شراء من تاجر (منتجات جديدة أو إعادة طلب)',
    'edit-purchase-meta-form': 'تعديل بيانات فاتورة الشراء',
    'edit-payment-form': 'تعديل دفعة السداد للتاجر',
    'expense-form': 'تسجيل مصروف',
    'edit-expense-form': 'تعديل المصروف',
    'return-form': 'تسجيل مرتجع مرتبط بالفاتورة',
    'supplier-return-form': 'تسجيل مرتجع للمورد',
    'monthly-obligation-form': 'إضافة التزام شهري',
    'edit-obligation-form': 'تعديل بيانات الالتزام الشهري',
    'monthly-actual-form': 'تأكيد المصروف الفعلي',
    'opening-cash-form': 'الرصيد النقدي الافتتاحي',
    'treasury-transfer-form': 'تحويل بين الحسابات',
    'transfer-form': 'تحويل مخزون بين الفروع',
    'damage-form': 'تسجيل تالف أو إعدام مخزون',
    'adjust-form': 'تسوية رصيد المخزون',
  };
  const modalTitle = modalTitles[formId] ?? 'تسجيل سداد';
  root.innerHTML = `<div class="modal-backdrop"><section class="modal-card ${formId === 'purchase-form' ? 'product-variants-modal' : ''}" role="dialog" aria-modal="true"><div class="modal-heading"><h2>${modalTitle}</h2><button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button></div><form id="${formId}" class="form-stack modal-form">${html}<div class="modal-actions"><button type="button" class="button button-secondary" data-close-modal>إلغاء</button><button type="submit" class="button button-primary">${submitText}</button></div></form></section></div>`;
  root.querySelectorAll('[data-close-modal]').forEach((button) => button.addEventListener('click', () => { root.innerHTML = ''; }));
  // Modal backdrop click dismissal disabled: tapping outside does NOT discard the popup.
  let isSubmitting = false;
  root.querySelector(`#${formId}`).addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    isSubmitting = true;
    const button = event.currentTarget.querySelector('[type=submit]'); button.disabled = true;
    try {
      const data = convert(Object.fromEntries(new FormData(event.currentTarget)));
      let skipConfirm = false;
      if (typeof options?.confirmBeforeSubmit === 'function') {
        const verdict = await options.confirmBeforeSubmit(data);
        if (verdict === false) {
          isSubmitting = false;
          button.disabled = false;
          return;
        }
        if (verdict === 'confirmed') skipConfirm = true;
      }
      await api(endpoint, { method, skipConfirm, body: JSON.stringify(data) });
      root.innerHTML = '';
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      render();
      toast(successMessage);
    } catch (error) { isSubmitting = false; toast(error.message, 'error'); button.disabled = false; }
  });
}

function bindFinancialMap() {
  bindAccounting();
  document.querySelectorAll('[data-fm-preset]').forEach((btn) => btn.addEventListener('click', () => {
    state.financialMapRange = btn.dataset.fmPreset;
    state.financialMapCustomRange = null;
    state.financialMapKey = null;
    void loadFinancialMap(btn.dataset.fmPreset);
  }));

  document.querySelector('#fm-date-filter')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const from = String(fd.get('from') || '').trim();
    const to = String(fd.get('to') || '').trim();
    if ((from && !to) || (!from && to)) {
      toast('يجب تحديد تاريخي البداية والنهاية معاً أو تركهما فارغين', 'error');
      return;
    }
    if (from && to && from> to) {
      toast('تاريخ البداية لازم يكون قبل تاريخ النهاية', 'error');
      return;
    }
    if (!from && !to) {
      state.financialMapRange = 'all';
      state.financialMapCustomRange = null;
      state.financialMapKey = null;
      void loadFinancialMap('all');
      return;
    }
    const storeId = state.data?.selectedStoreId;
    const query = new URLSearchParams({
      storeId,
      from,
      to,
      tzOffset: String(new Date().getTimezoneOffset()),
      limit: '200',
      offset: '0'
    });
    state.financialMapRange = syncPresetWithDates(null, from, to, ['all', 'today', 'week', 'month', 'year'], 'rolling7', 'all');
    state.financialMapCustomRange = { from, to };
    state.financialMapKey = `${storeId}:${from}:${to}`;
    void api(`/api/reports/financial-map?${query.toString()}`).then((res) => {
      state.financialMap = res;
      render();
    }).catch((err) => toast(err.message, 'error'));
  });

  document.querySelector('#reset-fm-filter')?.addEventListener('click', () => {
    state.financialMapRange = 'all';
    state.financialMapCustomRange = null;
    state.financialMapKey = null;
    void loadFinancialMap('all');
  });

  document.querySelector('#load-more-fm-btn')?.addEventListener('click', () => {
    void loadFinancialMap(state.financialMapRange, {
      append: true,
      offset: state.financialMap?.timeline?.length ?? 0,
      customFrom: state.financialMapCustomRange?.from ?? null,
      customTo: state.financialMapCustomRange?.to ?? null
    });
  });
}

function bindExpenses() {
  bindMonthlyExpenses();

  const openExpenseModal = () => {
    const decimals = currencyDecimals(state.data.company.currency);
    const date = localDateIso();
    supplierModal(`<label>تصنيف المصروف<select name="categoryCode"><option value="UTILITIES">مرافق وفواتير (كهرباء/ماء/إنترنت)</option><option value="RENT">إيجار المحل</option><option value="TRANSPORT">نقل ومواصلات</option><option value="MAINTENANCE">صيانة</option><option value="SUPPLIES">مستلزمات تشغيل</option><option value="OTHER">مصروفات أخرى</option></select></label><div class="form-grid"><label>المبلغ (${state.data.company.currency})<input name="amount" inputmode="decimal" required autofocus></label><label>تاريخ المصروف<input name="expenseDate" type="date" value="${date}" required></label></div><label>طريقة الدفع<select name="paymentMethod"><option value="CASH_DRAWER">الدرج النقدي</option><option value="CASH_SAFE">الخزينة</option><option value="BANK_TRANSFER">تحويل بنكي</option></select></label><label>ملاحظات وبيان المصروف (كهرباء، بوفيه...)<input name="notes" maxlength="500" placeholder="مثال: فاتورة كهرباء"></label><label>رقم مرجعي (اختياري)<input name="referenceNumber" maxlength="80"></label><input type="hidden" name="storeId" value="${state.data.selectedStoreId}"><input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`, 'expense-form', '/api/expenses', (data) => ({ ...data, amount: toMinor(data.amount, decimals) }), 'تم تسجيل المصروف بنجاح وخصمه من الخزينة والمكسب');
  };

  document.querySelector('#new-expense')?.addEventListener('click', openExpenseModal);
  document.querySelectorAll('.edit-expense-btn').forEach((btn) => btn.addEventListener('click', () => {
    const expenseId = btn.dataset.editExpense;
    const expense = (state.data.expenses ?? []).find((e) => e.id === expenseId);
    if (!expense) return;
    const decimals = currencyDecimals(state.data.company.currency);
    const amountDec = decimalPrice(expense.amount);
    const categoryCodeByName = {
      'إيجار المحل': 'RENT',
      'مرافق وفواتير': 'UTILITIES',
      'نقل ومواصلات': 'TRANSPORT',
      'صيانة': 'MAINTENANCE',
      'مستلزمات تشغيل': 'SUPPLIES',
      'مصروفات أخرى': 'OTHER',
    };
    const catCode = expense.categoryCode || categoryCodeByName[expense.category] || 'OTHER';
    const catOptions = [
      ['UTILITIES', 'مرافق وفواتير (كهرباء/ماء/إنترنت)'],
      ['RENT', 'إيجار المحل'],
      ['TRANSPORT', 'نقل ومواصلات'],
      ['MAINTENANCE', 'صيانة'],
      ['SUPPLIES', 'مستلزمات تشغيل'],
      ['OTHER', 'مصروفات أخرى'],
    ].map(([code, label]) => `<option value="${code}" ${code === catCode ? 'selected' : ''}>${label}</option>`).join('');
    const methodOptions = [
      ['CASH_DRAWER', 'الدرج النقدي'],
      ['CASH_SAFE', 'الخزينة'],
      ['BANK_TRANSFER', 'تحويل بنكي'],
    ].map(([code, label]) => `<option value="${code}" ${code === expense.paymentMethod ? 'selected' : ''}>${label}</option>`).join('');
    supplierModal(
      `<label>تصنيف المصروف<select name="categoryCode">${catOptions}</select></label>
       <div class="form-grid">
         <label>المبلغ (${state.data.company.currency})<input name="amount" inputmode="decimal" value="${escapeHtml(amountDec)}" required autofocus></label>
         <label>تاريخ المصروف<input name="expenseDate" type="date" value="${escapeHtml(expense.date)}" required></label>
       </div>
       <label>طريقة الدفع<select name="paymentMethod">${methodOptions}</select></label>
       <label>ملاحظات وبيان المصروف<input name="notes" maxlength="500" value="${escapeHtml(expense.notes ?? '')}"></label>
       <label>رقم مرجعي (اختياري)<input name="referenceNumber" maxlength="80" value="${escapeHtml(expense.referenceNumber ?? '')}"></label>
       <input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`,
      'edit-expense-form',
      `/api/expenses/${encodeURIComponent(expense.id)}`,
      (data) => ({ ...data, amount: toMinor(data.amount, decimals) }),
      'تم تعديل المصروف وتحديث الحسابات والأرباح بنجاح',
      'PATCH',
    );
  }));
  document.querySelectorAll('.delete-expense-btn').forEach((btn) => btn.addEventListener('click', async () => {
    const expenseId = btn.dataset.deleteExpense;
    if (!expenseId) return;
    btn.disabled = true;
    try {
      await api(`/api/expenses/${encodeURIComponent(expenseId)}`, { method: 'DELETE' });
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      render();
      toast('تم حذف المصروف وإعادة احتساب الأرباح والمسار المالي بنجاح');
    } catch (err) {
      btn.disabled = false;
      toast(err.message, 'error');
    }
  }));
}

async function fetchPurchasesHistory(offset, append, button = null) {
  const requestKey = currentPurchasesFilterKey();
  try {
    const queryObj = {
      storeId: state.data.selectedStoreId,
      offset: String(offset),
      limit: '50',
      tzOffset: String(new Date().getTimezoneOffset()),
    };
    const searchVal = (state.supplierSearch ?? '').trim();
    if (searchVal) queryObj.search = searchVal;
    if (state.supplierFrom && state.supplierTo) {
      queryObj.from = state.supplierFrom;
      queryObj.to = state.supplierTo;
    }
    const params = new URLSearchParams(queryObj);
    const result = await api(`/api/purchases?${params.toString()}`);
    state.purchasesHistory = append ? [...(state.purchasesHistory ?? []), ...result.payload.purchases] : result.payload.purchases;
    state.purchasesSuppliers = result.payload.suppliers;
    state.purchasesHistoryTotal = result.payload.total;
    state.purchasesSummary = result.payload.summary;
    state.purchasesKey = requestKey;
    render();
  } catch (error) {
    state.purchasesKey = null;
    toast(error.message, 'error');
    if (button) button.disabled = false;
  }
}

function findLoadedPurchase(purchaseId) {
  const fromPaged = (state.purchasesHistory ?? []).find((item) => item.id === purchaseId);
  if (fromPaged) {
    const sup = (state.purchasesSuppliers ?? state.data.suppliers ?? []).find((s) => s.id === fromPaged.supplierId);
    return { purchase: fromPaged, supplier: sup };
  }
  const sup = (state.data.suppliers ?? []).find((s) => (s.purchases ?? []).some((p) => p.id === purchaseId));
  return { purchase: sup?.purchases?.find((p) => p.id === purchaseId) ?? null, supplier: sup ?? null };
}

function showDevelopmentResetModal() {
  const root = getModalRoot();
  const isZeroLoginBeta = Boolean(state.data?.betaAutoLogin);
  const expectedPhrase = isZeroLoginBeta ? 'مسح جميع البيانات' : 'مسح بيانات التطوير';
  root.innerHTML = `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="development-reset-title"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">النسخة التجريبية</span><h2 id="development-reset-title">مسح جميع البيانات التشغيلية</h2></div><button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button></div><form id="development-reset-form" class="form-stack modal-form"><div class="license-expiry-banner license-expiry-banner-critical"><span>سيتم مسح جميع المنتجات والمخزون والمبيعات والمشتريات والتجار والمصروفات والقيود والشيفتات لتبدأ من جديد على نظافة.</span></div><label>أعد كتابة عبارة التأكيد: <strong>${expectedPhrase}</strong><input name="confirmation" required autocomplete="off" placeholder="${expectedPhrase}"></label>${isZeroLoginBeta ? '' : '<label>كلمة مرور مدير النظام الحالية<input name="currentPassword" type="password" required autocomplete="current-password"></label>'}<div class="modal-actions"><button type="button" class="button button-secondary" data-close-modal>إلغاء</button><button type="submit" class="button button-danger">مسح جميع البيانات</button></div></form></section></div>`;
  root.querySelectorAll('[data-close-modal]').forEach((button) => button.addEventListener('click', () => { root.innerHTML = ''; }));
  root.querySelector('#development-reset-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitButton = event.currentTarget.querySelector('[type="submit"]');
    const form = new FormData(event.currentTarget);
    const confirmation = String(form.get('confirmation') ?? '').trim();
    if (confirmation !== expectedPhrase) {
      toast(`اكتب عبارة التأكيد (${expectedPhrase}) كما تظهر تمامًا`, 'error');
      return;
    }
    const accepted = await showConfirmModal({
      title: 'تأكيد نهائي لمسح جميع البيانات',
      message: 'سيتم حذف جميع بيانات التشغيل نهائيًا من هذه النسخة التجريبية. هل تريد المتابعة؟',
      confirmText: 'مسح جميع البيانات',
      cancelText: 'إلغاء',
      danger: true,
    });
    if (!accepted) return;
    submitButton.disabled = true;
    try {
      const payload = isZeroLoginBeta
        ? { confirmation }
        : { confirmation, currentPassword: String(form.get('currentPassword') ?? '') };
      const result = await api('/api/dev/reset-operational-data', {
        method: 'POST',
        skipConfirm: true,
        body: JSON.stringify(payload),
      });
      root.innerHTML = '';
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      render();
      const rowsRemoved = Object.values(result.deleted ?? {}).reduce((sum, count) => sum + Number(count || 0), 0);
      toast(`تم مسح جميع البيانات بنجاح (${rowsRemoved} سجل) — يمكنك البدء من جديد الآن.`);
    } catch (error) {
      toast(error.message, 'error');
      submitButton.disabled = false;
    }
  });
}

function bindSuppliers() {
  document.querySelector('#new-supplier')?.addEventListener('click', () => supplierModal('<label>اسم التاجر<input name="name" required minlength="2" maxlength="120"></label><label>رقم الهاتف<input name="phone" maxlength="40" type="tel"></label><label>ملاحظات<input name="notes" maxlength="500"></label>', 'supplier-form', '/api/suppliers'));
  const purchase = (supplierId = '', initialProductId = '', copyFromProductId = '') => {
    const activeSuppliers = state.data.suppliers.filter((supplier) => supplier.isActive !== false);
    if (!activeSuppliers.length) { toast('أضف تاجرًا نشطًا أو أعد تفعيل تاجر من الأرشيف قبل تسجيل الفاتورة', 'error'); return; }
    const products = state.data.products.filter((product) => product.itemKind === 'PRODUCT' && product.isActive && product.variants.some((variant) => variant.isActive));
    if (initialProductId && !products.some((product) => product.id === initialProductId)) {
      toast('الموديل لم يعد نشطًا أو لا يمكن طلبه. حدّث المخزون وحاول مرة أخرى.', 'error');
      return;
    }

    let groupIndex = 0;
    const selections = new Map();
    const groupStates = new Map();
    const currency = state.data.company.currency;
    const decimals = currencyDecimals(currency);
    const initialMode = copyFromProductId ? 'NEW' : (initialProductId ? 'EXISTING' : (products.length> 0 ? 'EXISTING' : 'NEW'));

    const isColorOptionName = (name) => ['لون', 'اللون', 'color'].includes(String(name ?? '').trim().toLowerCase());
    const isSizeOptionName = (name) => ['مقاس', 'المقاس', 'size'].includes(String(name ?? '').trim().toLowerCase());

    const parseOptionValues = (rawText) => {
      const seen = new Set();
      const result = [];
      for (const part of String(rawText ?? '').split(/[,،]/)) {
        const clean = part.trim();
        if (!clean) continue;
        const norm = clean.toLowerCase();
        if (seen.has(norm)) continue;
        seen.add(norm);
        result.push(clean);
      }
      return result;
    };

    const syncColorsIntoOptions = (gs) => {
      const parsedColors = parseOptionValues(gs.colorValuesText);
      const nonColorOpts = (gs.options ?? []).filter((opt) => !isColorOptionName(opt.name));
      gs.options = parsedColors.length
        ? [{ name: 'اللون', valuesText: parsedColors.join('، ') }, ...nonColorOpts]
        : nonColorOpts;
    };

    const applyCartonToGroupState = (gs) => {
      if (!Array.isArray(gs.cartons) || !gs.cartons.length) {
        gs.cartons = [{ typeId: 'men', cartonSize: 10, count: 1 }];
      }
      const colors = parseOptionValues(gs.colorValuesText);
      const dist = buildMultiCartonDistribution({
        cartons: gs.cartons,
        colors,
      });
      const customExtraOpts = (gs.options ?? []).filter(
        (opt) => !isColorOptionName(opt.name) && !isSizeOptionName(opt.name),
      );
      gs.options = [
        ...dist.options.map((opt) => ({
          name: opt.name,
          valuesText: opt.values.join('، '),
        })),
        ...customExtraOpts,
      ];
      gs.newQuantities = new Map(dist.quantitiesMap);
      gs.cartonEvenSplit = dist.evenSplit;
      gs.useCartonPreset = true;
      return dist;
    };

    const ensureGroupState = (index, preferredMode = null) => {
      const key = String(index);
      let gs = groupStates.get(key);
      if (!gs) {
        const resolvedMode = preferredMode === 'EXISTING' && products.length> 0
          ? 'EXISTING'
          : (preferredMode || (products.length> 0 ? 'EXISTING' : 'NEW'));
        gs = {
          mode: resolvedMode === 'NEW' ? 'NEW' : 'EXISTING',
          options: [],
          newQuantities: new Map(),
          cartons: [{ typeId: 'men', cartonSize: 10, count: 1 }],
          colorValuesText: '',
          cartonMatrixOpen: false,
          cartonEvenSplit: true,
          useCartonPreset: true,
        };
        applyCartonToGroupState(gs);
        groupStates.set(key, gs);
      }
      return gs;
    };

    const buildInlineProductPlan = (section, gs) => {
      const index = section.dataset.purchaseGroup;
      const name = String(section.querySelector(`[name="newProductName_${index}"]`)?.value ?? '').trim();
      const rawSku = String(section.querySelector(`[name="newProductSku_${index}"]`)?.value ?? '').trim();
      const baseSku = rawSku || 'NEW';
      const categoryId = String(section.querySelector(`[name="newProductCategory_${index}"]`)?.value ?? '').trim() || null;

      const normalizedOptions = [];
      const seenNames = new Set();
      let duplicateOptionName = false;
      for (const rawOpt of gs.options) {
        const optName = String(rawOpt.name ?? '').trim();
        const values = parseOptionValues(rawOpt.valuesText);
        if (!optName && !values.length) continue;
        if (!optName || !values.length) {
          return {
            name, rawSku, categoryId,
            options: normalizedOptions,
            combinations: [],
            overLimit: false,
            incompleteOption: true,
            duplicateOptionName: false,
          };
        }
        const normName = optName.toLowerCase();
        if (seenNames.has(normName)) {
          duplicateOptionName = true;
          break;
        }
        seenNames.add(normName);
        normalizedOptions.push({
          key: `option_${normalizedOptions.length + 1}`,
          name: optName.slice(0, 64),
          values: values.slice(0, 50),
        });
      }

      if (duplicateOptionName) {
        return {
          name, rawSku, categoryId,
          options: normalizedOptions,
          combinations: [],
          overLimit: false,
          incompleteOption: false,
          duplicateOptionName: true,
        };
      }

      let comboCount = 1;
      for (const opt of normalizedOptions) comboCount *= opt.values.length;
      if (comboCount> 200) {
        return {
          name, rawSku, categoryId,
          options: normalizedOptions,
          combinations: [],
          overLimit: true,
          comboCount,
          incompleteOption: false,
          duplicateOptionName: false,
        };
      }

      let combos = [{}];
      for (const opt of normalizedOptions) {
        const next = [];
        for (const existing of combos) {
          for (const val of opt.values) {
            next.push({ ...existing, [opt.key]: val });
          }
        }
        combos = next;
      }

      const usedSkus = new Set();
      const cleanBase = rawSku.toUpperCase().replace(/\s+/g, '-').slice(0, 64);
      const combinations = combos.map((attrs, idx) => {
        const comboKey = normalizedOptions.length
          ? normalizedOptions.map((opt) => `${opt.name}=${attrs[opt.key]}`).join(':::')
          : '__SINGLE__';
        const sku = normalizedOptions.length
          ? buildSemanticVariantSku(baseSku, attrs, idx, usedSkus)
          : (cleanBase || `NEW-${idx + 1}`);
        usedSkus.add(sku.toLowerCase());
        const label = normalizedOptions.length
          ? normalizedOptions.map((opt) => `${opt.name}: ${attrs[opt.key]}`).join(' · ')
          : (name || 'صنف مفرد');
        const qty = gs.newQuantities.get(comboKey) ?? 0;
        return { comboKey, attributes: attrs, sku, label, qty };
      });

      return {
        name, rawSku, categoryId,
        options: normalizedOptions,
        combinations,
        overLimit: false,
        incompleteOption: false,
        duplicateOptionName: false,
      };
    };

    const categoryOptionsMarkup = () => `<option value="">بدون فئة</option>${(state.data.categories ?? []).map((cat) => `<option value="${cat.id}">${escapeHtml(cat.name)}</option>`).join('')}`;

    const groupMarkup = (index, preferredMode = null) => {
      const gs = ensureGroupState(index, preferredMode);
      const isNew = gs.mode === 'NEW';
      const activeColorSet = new Set(parseOptionValues(gs.colorValuesText).map((c) => c.toLowerCase()));
      return `
        <section class="invoice-model-card" data-purchase-group="${index}">
          <div class="invoice-model-head" style="flex-direction:column;align-items:stretch;gap:var(--sp-8);">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);flex-wrap:wrap;">
              <div class="product-kind-toggle" style="margin-bottom:0;max-width:420px;">
                <button type="button" class="product-kind-btn ${!isNew ? 'active' : ''}" data-group-mode="EXISTING" ${!products.length ? 'disabled title="لا توجد منتجات مسجلة بعد — أضف منتجًا جديدًا داخل الفاتورة"' : ''}>منتج موجود (إعادة طلب)</button>
                <button type="button" class="product-kind-btn ${isNew ? 'active' : ''}" data-group-mode="NEW">+ منتج جديد</button>
              </div>
              <button type="button" class="text-action remove-purchase-group" style="color:var(--danger-ink);">× حذف</button>
            </div>

            <div class="purchase-existing-fields" ${isNew ? 'hidden' : ''}>
              <div class="purchase-group-inputs">
                <label style="margin:0;"><strong>الموديل:</strong>
                  <select name="purchaseProduct_${index}" style="margin-top:var(--sp-4);" ${isNew ? 'disabled' : ''}>
                    ${products.map((product) => `<option value="${product.id}" ${index === 0 && product.id === initialProductId ? 'selected' : ''}>${escapeHtml(product.name)} (${escapeHtml(product.sku)})</option>`).join('')}
                  </select>
                </label>
                <label style="margin:0;"><strong>سعر الشراء / الجملة (${currency}):</strong>
                  <input name="purchaseCost_${index}" inputmode="decimal" required placeholder="مثال: 300" style="margin-top:var(--sp-4);">
                </label>
                <label style="margin:0;"><strong>سعر البيع (${currency}):</strong>
                  <input name="purchaseRetailPrice_${index}" inputmode="decimal" placeholder="اختياري" style="margin-top:var(--sp-4);">
                </label>
              </div>
            </div>

            <div class="purchase-new-fields" ${!isNew ? 'hidden' : ''}>
              ${products.length> 0 ? `
                <div class="purchase-copy-product-box" ${!isNew ? 'hidden' : ''} style="margin-bottom:var(--sp-8);padding:var(--sp-8) var(--sp-8);border-radius:var(--r-control);background:var(--bg-page);border:1px dashed var(--line-strong, var(--hairline-strong));">
                  <label style="margin:0;font-size:var(--fs-13);"><strong>نسخ مواصفات منتج موجود (ينسخ الفئة والألوان والمقاسات والأسعار تلقائيًا):</strong>
                    <select data-copy-from-product="${index}" style="margin-top:var(--sp-4);">
                      <option value="">— بدء منتج جديد من الصفر —</option>
                      ${products.map((product) => `<option value="${product.id}" ${index === 0 && product.id === copyFromProductId ? 'selected' : ''}>نسخ من: ${escapeHtml(product.name)} (${escapeHtml(product.sku)})</option>`).join('')}
                    </select>
                  </label>
                </div>
              ` : ''}
              <div class="form-grid" style="gap:var(--sp-8);margin-bottom:var(--sp-8);">
                <label style="margin:0;"><strong>اسم المنتج الجديد:</strong>
                  <input name="newProductName_${index}" minlength="2" maxlength="120" placeholder="مثال: كوتشي ميلانو رانينج" ${isNew ? 'required' : ''} style="margin-top:var(--sp-4);">
                </label>
                <label style="margin:0;"><strong>كود المنتج:</strong>
                  <input name="newProductSku_${index}" maxlength="64" placeholder="مثال: MIL-205" ${isNew ? 'required' : ''} style="margin-top:var(--sp-4);">
                </label>
                <label style="margin:0;"><strong>الفئة:</strong>
                  <div class="category-select-row" style="margin-top:var(--sp-4);">
                    <select name="newProductCategory_${index}" data-inline-category-select>
                      ${categoryOptionsMarkup()}
                    </select>
                    <button type="button" class="text-action" data-inline-category-btn="${index}">+ فئة</button>
                  </div>
                </label>
              </div>
              <div class="form-grid" style="gap:var(--sp-8);margin-bottom:var(--sp-8);">
                <label style="margin:0;"><strong>سعر الشراء / الجملة (${currency}):</strong>
                  <input name="newPurchaseCost_${index}" inputmode="decimal" ${isNew ? 'required' : ''} placeholder="مثال: 300" style="margin-top:var(--sp-4);">
                </label>
                <label style="margin:0;"><strong>سعر البيع (${currency}) (اختياري):</strong>
                  <input name="newPurchaseRetailPrice_${index}" inputmode="decimal" placeholder="اختياري — للتسعير لاحقًا" style="margin-top:var(--sp-4);">
                </label>
              </div>
              <div class="carton-builder-box" data-carton-box="${index}" ${!isNew ? 'hidden' : ''} style="padding:var(--sp-12);border-radius:var(--r-control);background:var(--bg-page);border:1px solid var(--line-strong, var(--hairline-strong));display:grid;gap:var(--sp-8);margin-bottom:var(--sp-8);">
                <div data-carton-rows="${index}" style="display:grid;gap:var(--sp-8);"></div>
                <div style="display:flex;align-items:center;gap:var(--sp-8);flex-wrap:wrap;">
                  <button type="button" class="date-preset-chip" data-add-carton-row="${index}">+ إضافة كرتونة أخرى لهذا المنتج (نوع أو مقاس إضافي)</button>
                </div>
                <div style="display:grid;gap:var(--sp-4);">
                  <strong style="font-size:var(--fs-12);">ألوان سريعة (اضغط للإضافة أو الإزالة):</strong>
                  <div style="display:flex;gap:var(--sp-4);flex-wrap:wrap;">
                    ${QUICK_COLORS.map((c) => `<button type="button" class="date-preset-chip ${activeColorSet.has(c.toLowerCase()) ? 'active' : ''}" data-quick-color="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}
                  </div>
                  <div style="display:grid;grid-template-columns:minmax(90px,0.5fr) minmax(200px,2.5fr);gap:var(--sp-8);align-items:center;margin-top:var(--sp-2);">
                    <span style="font-size:var(--fs-13);font-weight:var(--fw-semibold);">الألوان:</span>
                    <input data-color-values="${index}" value="${escapeHtml(gs.colorValuesText)}" placeholder="اختر من الألوان السريعة بالأعلى أو اكتب ألوان مفصولة بفاصلة (مثال: أسود، أبيض) — اتركه فارغًا لبدون لون">
                  </div>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);flex-wrap:wrap;padding-top:var(--sp-8);border-top:1px dashed var(--line-strong, var(--hairline-strong));">
                  <span data-carton-summary="${index}" style="font-size:var(--fs-12);color:var(--ink);"></span>
                  <button type="button" class="button button-secondary button-sm" data-carton-toggle-matrix="${index}">تعديل المقاسات وجدول الكميات ▾</button>
                </div>
              </div>
              <div  data-inline-options-box="${index}" ${!isNew || !gs.cartonMatrixOpen ? 'hidden' : ''} style="padding:var(--sp-8);border-radius:var(--r-control);background:var(--bg-page);border:1px solid var(--hairline);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);flex-wrap:wrap;margin-bottom:var(--sp-8);">
                  <strong style="font-size:var(--fs-12);">المقاسات والخيارات الإضافية:</strong>
                  <div style="display:flex;gap:var(--sp-4);flex-wrap:wrap;">
                    <button type="button" class="date-preset-chip" data-opt-preset="single">صنف مفرد (بدون خيارات)</button>
                    <button type="button" class="date-preset-chip" data-opt-add>+ إضافة خيار</button>
                  </div>
                </div>
                <div  data-inline-options-list="${index}" style="display:grid;gap:var(--sp-4);"></div>
              </div>
            </div>
          </div>
          <div class="invoice-model-body">
            <div class="purchase-model-meta-strip" data-group-meta="${index}"></div>
            <div class="purchase-variant-grid"></div>
          </div>
        </section>
      `;
    };

    const modalHtml = `
      <div class="form-grid" style="margin-bottom:var(--sp-8);gap:var(--sp-8);">
        <label>التاجر / المورد
          <select name="supplierId">
            ${activeSuppliers.map((supplier) => `<option value="${supplier.id}" ${supplier.id === supplierId ? 'selected' : ''}>${escapeHtml(supplier.name)}</option>`).join('')}
          </select>
        </label>
        <label>رقم فاتورة التاجر (اختياري)
          <input name="invoiceNumber" maxlength="80" placeholder="يُنشأ رقم تلقائي إذا تُرك فارغاً">
        </label>
      </div>

      <div class="purchase-live-planner" id="purchase-live-planner" style="margin-bottom:var(--sp-8);">
        <div class="purchase-compact-bar">
          <div class="purchase-compact-stats">
            <span class="purchase-stat-chip">
              <small>الجملة:</small>
              <strong id="planner-cost-total"><bdi dir="ltr">0.00 ${currency}</bdi></strong>
              <em id="planner-pieces-count" class="planner-sub-muted">(0 قطعة)</em>
            </span>
            <span class="purchase-stat-chip">
              <small>البيع:</small>
              <strong id="planner-retail-total" style="color:var(--purple);"><bdi dir="ltr">0.00 ${currency}</bdi></strong>
              <em id="planner-priced-count" class="planner-sub-muted">(0/0)</em>
            </span>
            <span class="purchase-stat-chip">
              <small>الربح:</small>
              <strong id="planner-profit-total">—</strong>
              <em id="planner-profit-sub" class="planner-sub-muted"></em>
            </span>
          </div>
          <label class="purchase-target-check">
            <input type="checkbox" id="purchase-target-enabled" name="targetProfitEnabled">
            <span>تحديد نسبة ربح (اختياري)</span>
          </label>
        </div>

        <div class="purchase-target-panel" id="purchase-target-panel" hidden>
          <div class="purchase-target-controls">
            <label class="purchase-target-input-wrap">
              <span>نسبة الربح %:</span>
              <input type="number" id="purchase-target-percent" name="targetProfitPercent" min="0" max="100000" step="0.5" placeholder="100">
            </label>
            <div class="purchase-target-presets">
              <button type="button" class="date-preset-chip" data-target-preset="30">30%</button>
              <button type="button" class="date-preset-chip" data-target-preset="50">50%</button>
              <button type="button" class="date-preset-chip" data-target-preset="75">75%</button>
              <button type="button" class="date-preset-chip" data-target-preset="100">100%</button>
              <button type="button" class="date-preset-chip" data-target-preset="150">150%</button>
            </div>
            <div class="purchase-target-inline-goal">
              <small>المطلوب بيعه:</small>
              <strong id="planner-target-total">—</strong>
              <span id="planner-target-sub" class="planner-sub-muted"></span>
            </div>
          </div>
          <div class="purchase-target-formula-banner" id="purchase-target-formula-banner" hidden></div>
          <div class="purchase-target-progress-track">
            <div class="purchase-target-progress-fill" id="purchase-target-progress-fill" style="width:0%"></div>
          </div>
          <div class="purchase-target-remaining-banner" id="purchase-target-remaining-banner"></div>
        </div>
      </div>

      <div id="purchase-lines">${groupMarkup(groupIndex, initialMode)}</div>

      <div style="display:flex;gap:var(--sp-8);flex-wrap:wrap;margin-bottom:var(--sp-12);">
        <button id="add-purchase-new-product" type="button" class="button button-secondary">
          + إضافة منتج جديد للفاتورة
        </button>
        ${products.length> 0 ? '<button id="add-purchase-product" type="button" class="button button-secondary">+ إعادة طلب منتج موجود</button>' : ''}
      </div>

      <!-- Clean Payment & Summary Box -->
      <div class="invoice-summary-box">
        <div class="invoice-summary-row grand-total">
          <span>إجمالي الفاتورة المستحق للتاجر (سعر الجملة):</span>
          <strong id="invoice-grand-total-text">0.00 ${currency}</strong>
        </div>
        <div class="invoice-summary-row">
          <span>إجمالي قيمة البيع المحددة (سعر البيع الفعلي):</span>
          <strong id="invoice-expected-retail-text" style="color:var(--purple);">0.00 ${currency}</strong>
        </div>
        <div class="invoice-summary-row">
          <span>صافي الربح الفعلي المتوقع عند البيع:</span>
          <strong id="invoice-expected-profit-text">—</strong>
        </div>

        <div style="display:grid;gap:var(--sp-4);">
          <label><strong>طريقة السداد:</strong></label>
          <div class="product-kind-toggle" id="payment-choice-toggle" style="margin-bottom:0;">
            <button type="button" class="product-kind-btn active" data-pay-mode="FULL_CASH">دفع كاش كامل</button>
            <button type="button" class="product-kind-btn" data-pay-mode="FULL_CREDIT">⏳ آجل بالكامل (على الحساب)</button>
            <button type="button" class="product-kind-btn" data-pay-mode="PARTIAL">دفع جزء والباقي آجل</button>
          </div>
        </div>

        <div class="form-grid" id="payment-details-row">
          <label id="paid-amount-wrap">المبلغ المدفوع الآن (${currency})
            <input name="paidAmount" id="purchase-paid-input" inputmode="decimal" value="0" required>
          </label>
          <label>خزينة / وسيلة الدفع
            <select name="paymentMethod">
              <option value="CASH">الدرج النقدي (كاش)</option>
              <option value="BANK_TRANSFER">تحويل بنكي</option>
              <option value="CARD">بطاقة بنكية</option>
              <option value="MOBILE">محفظة إلكترونية</option>
            </select>
          </label>
        </div>

        <div class="invoice-summary-row balance-due">
          <span>المتبقي لحساب التاجر (آجل):</span>
          <strong id="invoice-remaining-text">0.00 ${currency}</strong>
        </div>

        <label style="margin-top:var(--sp-4);">ملاحظات الفاتورة (اختياري)
          <input name="notes" maxlength="500" placeholder="ملاحظات أو رقم إذن الاستلام...">
        </label>
      </div>

      <input type="hidden" name="totalAmount" id="purchase-total-hidden" value="0">
      <input type="hidden" name="storeId" value="${state.data.selectedStoreId}">
      <input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">
    `;

    supplierModal(modalHtml, 'purchase-form', '/api/purchases', (data) => {
      const modalRoot = getModalRoot();
      const items = [];
      const newProducts = [];
      let exactTotalMinor = 0n;

      modalRoot.querySelectorAll('[data-purchase-group]').forEach((section) => {
        const index = section.dataset.purchaseGroup;
        const gs = ensureGroupState(index);

        if (gs.mode === 'EXISTING') {
          const groupSel = selections.get(index) ?? new Map();
          const unitCostVal = String(section.querySelector(`[name="purchaseCost_${index}"]`)?.value ?? '').trim();
          const retailVal = String(section.querySelector(`[name="purchaseRetailPrice_${index}"]`)?.value ?? '').trim();
          let groupHasQty = false;
          for (const [variantId, qtyNum] of groupSel.entries()) {
            const qty = Math.floor(Number(qtyNum) || 0);
            if (qty <= 0) continue;
            groupHasQty = true;
            if (!unitCostVal) throw new Error('يرجى كتابة سعر الشراء للقطعة لكل موديل في الفاتورة');
            const unitCostMinor = toMinor(unitCostVal, decimals);
            if (BigInt(unitCostMinor) <= 0n) throw new Error('سعر الجملة (الشراء) للقطعة يجب أن يكون أكبر من صفر');
            let retailMinor;
            if (retailVal) {
              retailMinor = toMinor(retailVal, decimals);
              if (BigInt(retailMinor) <= 0n) throw new Error('سعر البيع للقطعة يجب أن يكون أكبر من صفر، أو اتركه فارغًا للتسعير لاحقًا');
            }
            exactTotalMinor += BigInt(unitCostMinor) * BigInt(qty);
            items.push({
              variantId,
              quantity: String(qty),
              unitCost: unitCostMinor,
              ...(retailMinor ? { retailPrice: retailMinor } : {}),
            });
          }
          if (!groupHasQty) throw new Error('حدد كمية أكبر من صفر لتركيبة واحدة على الأقل في كل موديل بالفاتورة');
        } else {
          const plan = buildInlineProductPlan(section, gs);
          if (plan.name.length < 2) throw new Error('أدخل اسم المنتج الجديد (حرفان على الأقل)');
          if (!plan.rawSku) throw new Error(`أدخل كود المنتج «${plan.name}»`);
          if (plan.duplicateOptionName) throw new Error(`لا يمكن تكرار اسم الخيار داخل المنتج (${plan.name})`);
          if (plan.incompleteOption) throw new Error(`أكمل اسم الخيار وقيمه للمنتج (${plan.name}) أو احذف الصف الفارغ`);
          if (plan.overLimit) throw new Error(`عدد التركيبات للمنتج (${plan.name}) يتجاوز الحد الأقصى (200 تركيبة)`);
          if (!plan.combinations.length) throw new Error(`أضف تركيبة واحدة على الأقل للمنتج (${plan.name})`);

          const unitCostVal = String(section.querySelector(`[name="newPurchaseCost_${index}"]`)?.value ?? '').trim();
          if (!unitCostVal) throw new Error(`يرجى كتابة سعر الشراء للمنتج الجديد (${plan.name})`);
          const unitCostMinor = toMinor(unitCostVal, decimals);
          if (BigInt(unitCostMinor) <= 0n) throw new Error(`سعر الشراء للمنتج (${plan.name}) يجب أن يكون أكبر من صفر`);

          const retailVal = String(section.querySelector(`[name="newPurchaseRetailPrice_${index}"]`)?.value ?? '').trim();
          let retailMinor;
          if (retailVal) {
            retailMinor = toMinor(retailVal, decimals);
            if (BigInt(retailMinor) <= 0n) throw new Error(`سعر البيع للمنتج (${plan.name}) يجب أن يكون أكبر من صفر، أو اتركه فارغًا`);
          }

          let productPurchasedCount = 0;
          const variants = plan.combinations.map((combo) => {
            const qty = Math.max(0, Math.floor(Number(combo.qty) || 0));
            if (qty> 0) {
              productPurchasedCount += 1;
              exactTotalMinor += BigInt(unitCostMinor) * BigInt(qty);
            }
            return {
              sku: combo.sku,
              attributes: combo.attributes,
              quantity: String(qty),
              unitCost: unitCostMinor,
              ...(retailMinor ? { retailPrice: retailMinor } : {}),
              reorderPoint: '3',
            };
          });
          if (productPurchasedCount === 0) {
            throw new Error(`حدد كمية أكبر من صفر لتركيبة واحدة على الأقل للمنتج الجديد (${plan.name})`);
          }

          newProducts.push({
            name: plan.name,
            sku: plan.rawSku,
            ...(plan.categoryId ? { categoryId: plan.categoryId } : {}),
            options: plan.options,
            variants,
          });
        }
      });

      if (!items.length && !newProducts.length) {
        throw new Error('حدد كمية لتركيبة واحدة على الأقل في الفاتورة');
      }

      let targetProfitPercent = null;
      if (data.targetProfitEnabled) {
        const rawPct = String(data.targetProfitPercent ?? '').trim().replace(',', '.');
        if (!rawPct) throw new Error('أدخل نسبة الربح المستهدفة أو ألغِ تفعيل خيار نسبة الربح');
        const parsedPct = Number(rawPct);
        if (!Number.isFinite(parsedPct) || parsedPct < 0 || parsedPct> 100000) {
          throw new Error('نسبة الربح المستهدفة يجب أن تكون رقمًا صحيحًا بين 0 و 100000');
        }
        targetProfitPercent = parsedPct;
      }

      const mergedNewProducts = mergeDuplicateSkuNewProducts(newProducts);

      return {
        idempotencyKey: data.idempotencyKey,
        supplierId: data.supplierId,
        storeId: data.storeId,
        invoiceNumber: data.invoiceNumber ? String(data.invoiceNumber).trim() : undefined,
        notes: data.notes ? String(data.notes).trim() : undefined,
        paymentMethod: data.paymentMethod,
        targetProfitPercent,
        items,
        newProducts: mergedNewProducts,
        totalAmount: exactTotalMinor.toString(),
        paidAmount: toMinor(data.paidAmount, decimals),
      };
    }, 'تم حفظ الحركة في سجل التاجر', 'POST', {
      confirmBeforeSubmit: (payload) => confirmBankTransferIfInsufficient(payload.paymentMethod, payload.paidAmount),
    });

    const root = getModalRoot();
    const form = root.querySelector('#purchase-form');
    let currentPayMode = 'FULL_CASH';
    const fmtMoney = (minor) => money({ amount: minor.toString(), currency, decimals });

    const renderCartonRows = (section) => {
      if (!section) return;
      const index = section.dataset.purchaseGroup;
      const gs = ensureGroupState(index);
      const host = section.querySelector(`[data-carton-rows="${index}"]`);
      if (!host) return;
      host.innerHTML = gs.cartons.map((row, rowIdx) => `
        <div  data-carton-row="${rowIdx}" style="padding:var(--sp-8);border-radius:var(--r-control);background:var(--bg-card);border:1px solid var(--hairline);display:grid;gap:var(--sp-8);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:var(--sp-8);flex-wrap:wrap;">
              <strong style="font-size:var(--fs-12);">كرتونة ${rowIdx + 1}:</strong>
              <div style="display:inline-flex;align-items:center;gap:var(--sp-4);">
                <button type="button" class="date-preset-chip" data-carton-dec="${rowIdx}" aria-label="تقليل عدد الكراتين">−</button>
                <input type="number" min="1" step="1" data-carton-count="${rowIdx}" value="${row.count}" style="width:58px;text-align:center;font-weight:var(--fw-semibold);">
                <button type="button" class="date-preset-chip" data-carton-inc="${rowIdx}" aria-label="زيادة عدد الكراتين">+</button>
              </div>
              <span data-carton-row-pieces="${rowIdx}" style="font-size:var(--fs-12);color:var(--muted);">(${row.count} × ${row.cartonSize} = ${row.count * row.cartonSize} قطعة)</span>
            </div>
            ${gs.cartons.length> 1 ? `<button type="button" class="text-action" data-remove-carton-row="${rowIdx}" style="color:var(--danger-ink);">× حذف</button>` : ''}
          </div>
          <div>
            <small style="font-size:var(--fs-12);color:var(--muted);display:block;margin-bottom:var(--sp-4);">نوع الكرتونة (نطاق المقاسات):</small>
            <div style="display:flex;gap:var(--sp-4);flex-wrap:wrap;">
              ${CARTON_TYPES.map((ct) => `<button type="button" class="date-preset-chip ${gs.useCartonPreset && row.typeId === ct.id ? 'active' : ''}" data-carton-type="${ct.id}" data-carton-row="${rowIdx}">${escapeHtml(ct.label)} (${escapeHtml(ct.rangeLabel)})</button>`).join('')}
            </div>
          </div>
          <div>
            <small style="font-size:var(--fs-12);color:var(--muted);display:block;margin-bottom:var(--sp-4);">حجم الكرتونة:</small>
            <div style="display:flex;gap:var(--sp-4);flex-wrap:wrap;">
              ${CARTON_SIZES.map((sz) => `<button type="button" class="date-preset-chip ${gs.useCartonPreset && row.cartonSize === sz ? 'active' : ''}" data-carton-size="${sz}" data-carton-row="${rowIdx}">${sz} قطع</button>`).join('')}
            </div>
          </div>
        </div>
      `).join('');
    };

    const refreshCartonBoxSummary = (section, gs, plan) => {
      if (!section || gs.mode !== 'NEW') return;
      const index = section.dataset.purchaseGroup;
      const box = section.querySelector(`[data-carton-box="${index}"]`);
      if (!box) return;
      gs.cartons.forEach((row, rowIdx) => {
        const piecesEl = box.querySelector(`[data-carton-row-pieces="${rowIdx}"]`);
        if (piecesEl) {
          piecesEl.textContent = `(${row.count} × ${row.cartonSize} = ${row.count * row.cartonSize} قطعة)`;
        }
      });
      const activeColors = parseOptionValues(gs.colorValuesText);
      const activeColorNorms = new Set(activeColors.map((c) => c.toLowerCase()));
      box.querySelectorAll('[data-quick-color]').forEach((btn) => {
        btn.classList.toggle('active', activeColorNorms.has(String(btn.dataset.quickColor ?? '').trim().toLowerCase()));
      });
      const toggleBtn = box.querySelector(`[data-carton-toggle-matrix="${index}"]`);
      if (toggleBtn) {
        toggleBtn.textContent = gs.cartonMatrixOpen ? 'إخفاء المقاسات وجدول الكميات ▴' : 'تعديل المقاسات وجدول الكميات ▾';
      }
      const summaryEl = box.querySelector(`[data-carton-summary="${index}"]`);
      if (summaryEl) {
        const sizeOpt = (plan?.options ?? []).find((opt) => isSizeOptionName(opt.name));
        const totalQty = (plan?.combinations ?? []).reduce((sum, combo) => sum + (Number(combo.qty) || 0), 0);
        const totalCartons = gs.cartons.reduce((sum, r) => sum + Math.max(1, Number(r.count) || 1), 0);
        const cartonTags = gs.useCartonPreset
          ? gs.cartons.map((r) => {
            const typeObj = CARTON_TYPES.find((ct) => ct.id === r.typeId);
            return `${r.count}× ${escapeHtml(typeObj?.label ?? '')} (${escapeHtml(typeObj?.rangeLabel ?? '')})`;
          }).join(' + ')
          : '';
        const sizeSummary = gs.useCartonPreset
          ? `<strong>${totalCartons} كرتونة</strong> (${cartonTags})`
          : `المقاسات: <strong>${escapeHtml(sizeOpt?.values?.length ? sizeOpt.values.join('، ') : 'بدون مقاس (صنف مفرد)')}</strong>`;
        summaryEl.innerHTML = `${sizeSummary} · ${activeColors.length ? `الألوان: <strong>${escapeHtml(activeColors.join('، '))}</strong>` : '<strong>بدون لون</strong>'} · الإجمالي: <strong>${totalQty} قطعة</strong>${gs.useCartonPreset && !gs.cartonEvenSplit ? ' <span style="color:var(--muted);">(يمكنك ضبط الفروق من الجدول)</span>' : ''}`;
      }
    };

    const syncGroupRequiredFields = (section) => {
      if (!section) return;
      const index = section.dataset.purchaseGroup;
      const gs = ensureGroupState(index);
      const isNew = gs.mode === 'NEW';
      const existingWrap = section.querySelector('.purchase-existing-fields');
      const newWrap = section.querySelector('.purchase-new-fields');
      const copyBox = section.querySelector('.purchase-copy-product-box');
      const inlineOptBox = section.querySelector(`[data-inline-options-box="${index}"]`);
      const cartonBox = section.querySelector(`[data-carton-box="${index}"]`);
      if (existingWrap) existingWrap.hidden = isNew;
      if (newWrap) newWrap.hidden = !isNew;
      if (copyBox) copyBox.hidden = !isNew;
      if (cartonBox) cartonBox.hidden = !isNew;
      if (inlineOptBox) inlineOptBox.hidden = !isNew || !gs.cartonMatrixOpen;

      const existingSelect = section.querySelector(`[name="purchaseProduct_${index}"]`);
      const existingCost = section.querySelector(`[name="purchaseCost_${index}"]`);
      const newName = section.querySelector(`[name="newProductName_${index}"]`);
      const newSku = section.querySelector(`[name="newProductSku_${index}"]`);
      const newCost = section.querySelector(`[name="newPurchaseCost_${index}"]`);

      if (existingSelect) existingSelect.disabled = isNew;
      if (existingCost) { existingCost.disabled = isNew; existingCost.required = !isNew; }
      if (newName) { newName.disabled = !isNew; newName.required = isNew; }
      if (newSku) { newSku.disabled = !isNew; newSku.required = isNew; }
      if (newCost) { newCost.disabled = !isNew; newCost.required = isNew; }

      section.querySelectorAll('[data-group-mode]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.groupMode === gs.mode);
      });
    };

    const syncGroupDefaultRetailPrice = (section) => {
      if (!section) return;
      const index = section.dataset.purchaseGroup;
      const gs = ensureGroupState(index);
      if (gs.mode !== 'EXISTING') return;
      const productId = section.querySelector(`[name="purchaseProduct_${index}"]`)?.value;
      const product = products.find((item) => item.id === productId);
      const costInput = section.querySelector(`[name="purchaseCost_${index}"]`);
      const retailInput = section.querySelector(`[name="purchaseRetailPrice_${index}"]`);
      if (!product || !retailInput) return;

      const actualWac = computeProductActualWac(product.variants);
      if (costInput) {
        costInput.placeholder = actualWac && BigInt(actualWac.amount)> 0n
          ? `الفعلي: ${decimalPrice(actualWac)}`
          : 'مثال: 300';
      }

      const pricing = summarizeProductPricing(product);
      if (!pricing.allUnpriced && pricing.samePrice && pricing.singlePrice) {
        const existingDec = decimalPrice(pricing.singlePrice);
        retailInput.value = existingDec;
        retailInput.placeholder = `مثال: ${existingDec}`;
      } else {
        retailInput.value = '';
        retailInput.placeholder = pricing.allUnpriced
          ? 'بانتظار التسعير (اتركه إذا لم يُسعّر بعد)'
          : 'سعر بيع موحّد جديد (اختياري)';
      }
    };

    const renderInlineOptionsEditor = (section) => {
      const index = section.dataset.purchaseGroup;
      const gs = ensureGroupState(index);
      const listEl = section.querySelector(`[data-inline-options-list="${index}"]`);
      if (!listEl) return;
      const nonColorEntries = gs.options
        .map((opt, optIdx) => ({ opt, optIdx }))
        .filter(({ opt }) => !isColorOptionName(opt.name));
      if (!nonColorEntries.length) {
        listEl.innerHTML = '<div style="font-size:var(--fs-12);color:var(--muted);">بدون مقاسات أو خيارات إضافية — يمكنك تعديل الألوان من الأعلى أو الضغط على «+ إضافة خيار».</div>';
        return;
      }
      listEl.innerHTML = nonColorEntries.map(({ opt, optIdx }) => `
        <div  data-opt-index="${optIdx}" style="display:grid;grid-template-columns:minmax(110px,1fr) minmax(180px,2.2fr) auto;gap:var(--sp-4);align-items:center;">
          <input data-opt-name="${optIdx}" maxlength="64" value="${escapeHtml(opt.name)}" placeholder="اسم الخيار (مثال: المقاس)">
          <input data-opt-values="${optIdx}" value="${escapeHtml(opt.valuesText)}" placeholder="القيم مفصولة بفاصلة (مثال: 42، 43، 44)">
          <button type="button" class="text-action" data-opt-remove="${optIdx}" style="color:var(--danger-ink);" title="حذف الخيار">×</button>
        </div>
      `).join('');
    };

    const updatePurchaseTotal = () => {
      let totalCostMinor = 0n;
      let totalAssignedRetailMinor = 0n;
      let pricedCostMinor = 0n;
      let totalPieces = 0n;
      let pricedPieces = 0n;
      let unpricedPieces = 0n;
      const groupSnapshots = [];

      root.querySelectorAll('[data-purchase-group]').forEach((section) => {
        const index = section.dataset.purchaseGroup;
        const gs = ensureGroupState(index);
        const isNew = gs.mode === 'NEW';
        const product = !isNew
          ? products.find((item) => item.id === section.querySelector(`[name="purchaseProduct_${index}"]`)?.value)
          : null;
        const plan = isNew ? buildInlineProductPlan(section, gs) : null;
        if (isNew) {
          refreshCartonBoxSummary(section, gs, plan);
        }

        let groupQty = 0n;
        if (isNew) {
          for (const combo of plan?.combinations ?? []) {
            if (combo.qty> 0) groupQty += BigInt(combo.qty);
          }
        } else {
          const groupSel = selections.get(index) ?? new Map();
          for (const q of groupSel.values()) groupQty += BigInt(q);
        }

        const costInputName = isNew ? `newPurchaseCost_${index}` : `purchaseCost_${index}`;
        const retailInputName = isNew ? `newPurchaseRetailPrice_${index}` : `purchaseRetailPrice_${index}`;
        const costStr = String(section.querySelector(`[name="${costInputName}"]`)?.value ?? '').trim();
        let unitCostMinor = null;
        if (costStr) {
          try {
            const parsedCost = BigInt(toMinor(costStr, decimals));
            if (parsedCost> 0n) unitCostMinor = parsedCost;
          } catch { /* invalid cost input keeps the line unpriced */ }
        }

        const retailStr = String(section.querySelector(`[name="${retailInputName}"]`)?.value ?? '').trim();
        let unitRetailMinor = null;
        let retailInvalid = false;
        if (retailStr) {
          try {
            const parsedRetail = BigInt(toMinor(retailStr, decimals));
            if (parsedRetail> 0n) unitRetailMinor = parsedRetail;
            else retailInvalid = true;
          } catch {
            retailInvalid = true;
          }
        }

        const groupCostTotalMinor = (unitCostMinor ?? 0n) * groupQty;
        const hasGroupRetail = unitRetailMinor !== null && unitRetailMinor> 0n;
        const groupRetailTotalMinor = (hasGroupRetail ? unitRetailMinor : 0n) * groupQty;

        totalPieces += groupQty;
        totalCostMinor += groupCostTotalMinor;
        totalAssignedRetailMinor += groupRetailTotalMinor;
        if (hasGroupRetail) {
          pricedPieces += groupQty;
          pricedCostMinor += groupCostTotalMinor;
        } else {
          unpricedPieces += groupQty;
        }

        groupSnapshots.push({
          section,
          index,
          isNew,
          product,
          plan,
          groupQty,
          unitCostMinor,
          unitRetailMinor,
          hasGroupRetail,
          retailInvalid,
          groupCostTotalMinor,
          groupRetailTotalMinor,
        });
      });

      const totalFormatted = decimalPrice({ amount: totalCostMinor.toString(), decimals });
      form.querySelector('#purchase-total-hidden').value = totalFormatted;
      form.querySelector('#invoice-grand-total-text').textContent = fmtMoney(totalCostMinor);
      form.querySelector('#invoice-expected-retail-text').textContent = fmtMoney(totalAssignedRetailMinor);

      const plannerCostEl = form.querySelector('#planner-cost-total');
      const plannerPiecesEl = form.querySelector('#planner-pieces-count');
      const plannerRetailEl = form.querySelector('#planner-retail-total');
      const plannerPricedEl = form.querySelector('#planner-priced-count');
      const plannerProfitEl = form.querySelector('#planner-profit-total');
      const plannerProfitSubEl = form.querySelector('#planner-profit-sub');
      const invoiceProfitEl = form.querySelector('#invoice-expected-profit-text');

      const setLtrMoney = (element, value) => {
        if (!element) return;
        const valueNode = document.createElement('bdi');
        valueNode.dir = 'ltr';
        valueNode.textContent = value;
        element.replaceChildren(valueNode);
      };
      setLtrMoney(plannerCostEl, fmtMoney(totalCostMinor));
      if (plannerPiecesEl) plannerPiecesEl.textContent = `(${totalPieces.toString()} قطعة)`;
      setLtrMoney(plannerRetailEl, fmtMoney(totalAssignedRetailMinor));
      if (plannerPricedEl) plannerPricedEl.textContent = `(${pricedPieces.toString()}/${totalPieces.toString()} مسعّرة)`;

      if (pricedPieces === 0n) {
        if (plannerProfitEl) { plannerProfitEl.textContent = '—'; plannerProfitEl.style.color = ''; }
        if (plannerProfitSubEl) plannerProfitSubEl.textContent = '';
        if (invoiceProfitEl) { invoiceProfitEl.textContent = '—'; invoiceProfitEl.style.color = ''; }
      } else if (unpricedPieces> 0n) {
        const partialProfit = totalAssignedRetailMinor - pricedCostMinor;
        const profitColor = partialProfit < 0n ? 'var(--danger-ink)' : 'var(--success-ink)';
        if (plannerProfitEl) { plannerProfitEl.textContent = fmtMoney(partialProfit); plannerProfitEl.style.color = profitColor; }
        if (plannerProfitSubEl) plannerProfitSubEl.textContent = '(للمسعّر)';
        if (invoiceProfitEl) { invoiceProfitEl.textContent = `${fmtMoney(partialProfit)} (للقطع المسعّرة فقط)`; invoiceProfitEl.style.color = profitColor; }
      } else {
        const netProfit = totalAssignedRetailMinor - totalCostMinor;
        const roiPct = totalCostMinor> 0n ? (Number((netProfit * 1000n) / totalCostMinor) / 10).toFixed(1) : '0';
        const profitColor = netProfit < 0n ? 'var(--danger-ink)' : 'var(--success-ink)';
        if (plannerProfitEl) { plannerProfitEl.textContent = fmtMoney(netProfit); plannerProfitEl.style.color = profitColor; }
        if (plannerProfitSubEl) plannerProfitSubEl.textContent = `(${roiPct}%)`;
        if (invoiceProfitEl) { invoiceProfitEl.textContent = `${fmtMoney(netProfit)} (${roiPct}%)`; invoiceProfitEl.style.color = profitColor; }
      }

      const targetEnabled = Boolean(form.querySelector('#purchase-target-enabled')?.checked);
      const targetPanel = form.querySelector('#purchase-target-panel');
      const targetPctInput = form.querySelector('#purchase-target-percent');
      const plannerTargetEl = form.querySelector('#planner-target-total');
      const plannerTargetSubEl = form.querySelector('#planner-target-sub');
      const formulaBannerEl = form.querySelector('#purchase-target-formula-banner');
      const progressFillEl = form.querySelector('#purchase-target-progress-fill');
      const remainingBannerEl = form.querySelector('#purchase-target-remaining-banner');

      if (targetPanel) targetPanel.hidden = !targetEnabled;

      let targetSalesMinor = 0n;
      let remainingToTargetMinor = 0n;
      let activeTargetValid = false;

      const rawPctStr = String(targetPctInput?.value ?? '').trim().replace(',', '.');
      const parsedPct = rawPctStr !== '' ? Number(rawPctStr) : NaN;
      form.querySelectorAll('[data-target-preset]').forEach((chip) => {
        chip.classList.toggle('active', targetEnabled && Number(chip.dataset.targetPreset) === parsedPct);
      });

      if (!targetEnabled) {
        if (plannerTargetEl) plannerTargetEl.textContent = '—';
        if (plannerTargetSubEl) plannerTargetSubEl.textContent = '';
        if (formulaBannerEl) formulaBannerEl.hidden = true;
      } else if (!Number.isFinite(parsedPct) || parsedPct < 0) {
        if (plannerTargetEl) plannerTargetEl.textContent = '—';
        if (plannerTargetSubEl) plannerTargetSubEl.textContent = '';
        if (formulaBannerEl) formulaBannerEl.hidden = true;
        if (progressFillEl) progressFillEl.style.width = '0%';
        if (remainingBannerEl) {
          remainingBannerEl.className = 'purchase-target-remaining-banner';
          remainingBannerEl.innerHTML = '<span>اكتب نسبة الربح % (مثال: 100) لحساب إجمالي البيع المطلوب والمتبقي.</span>';
        }
      } else {
        activeTargetValid = true;
        const pctBps = BigInt(Math.round(parsedPct * 100));
        const targetProfitMinor = (totalCostMinor * pctBps + 5000n) / 10000n;
        targetSalesMinor = totalCostMinor + targetProfitMinor;
        remainingToTargetMinor = targetSalesMinor - totalAssignedRetailMinor;

        if (plannerTargetEl) plannerTargetEl.textContent = fmtMoney(targetSalesMinor);
        if (plannerTargetSubEl) plannerTargetSubEl.textContent = `(ربح ${escapeHtml(String(parsedPct))}% = ${escapeHtml(fmtMoney(targetProfitMinor))})`;
        if (formulaBannerEl) formulaBannerEl.hidden = true;

        const progressPct = targetSalesMinor> 0n
          ? Math.min(100, Math.max(0, Number((totalAssignedRetailMinor * 1000n) / targetSalesMinor) / 10))
          : 0;
        if (progressFillEl) progressFillEl.style.width = `${progressPct.toFixed(1)}%`;

        if (remainingBannerEl) {
          if (totalCostMinor === 0n) {
            remainingBannerEl.className = 'purchase-target-remaining-banner';
            remainingBannerEl.innerHTML = '<span>في انتظار إدخال سعر الجملة والكميات لحساب المتبقي.</span>';
          } else if (remainingToTargetMinor> 0n) {
            remainingBannerEl.className = 'purchase-target-remaining-banner is-pending';
            if (unpricedPieces === 1n) {
              remainingBannerEl.innerHTML = `<div><strong>فاضل لك ${escapeHtml(fmtMoney(remainingToTargetMinor))}</strong> عشان توصل للمبلغ المستهدف — باقي <strong>قطعة واحدة غير مسعّرة</strong>، لو اتسعرت بـ <strong>${escapeHtml(fmtMoney(remainingToTargetMinor))}</strong> توصل للهدف تمامًا.</div>`;
            } else if (unpricedPieces> 1n) {
              const avgPerUnpriced = (remainingToTargetMinor + unpricedPieces - 1n) / unpricedPieces;
              remainingBannerEl.innerHTML = `<div><strong>فاضل لك ${escapeHtml(fmtMoney(remainingToTargetMinor))}</strong> عشان توصل للمبلغ المستهدف (${escapeHtml(fmtMoney(targetSalesMinor))}) — باقي <strong>${unpricedPieces.toString()} قطع غير مسعّرة</strong> (متوسط <strong>${escapeHtml(fmtMoney(avgPerUnpriced))}</strong> للقطعة).</div>`;
            } else {
              remainingBannerEl.innerHTML = `<div><strong>فاضل لك ${escapeHtml(fmtMoney(remainingToTargetMinor))}</strong> عشان توصل للمبلغ المستهدف — كل القطع الحالية مسعّرة، أضف موديل جديد أو عدّل أسعار البيع.</div>`;
            }
          } else if (remainingToTargetMinor === 0n) {
            remainingBannerEl.className = 'purchase-target-remaining-banner is-reached';
            remainingBannerEl.innerHTML = `<div><strong>وصلت للهدف تمامًا.</strong> إجمالي البيع المسعّر <strong>${escapeHtml(fmtMoney(totalAssignedRetailMinor))}</strong> يُحقق ربحًا صافيًا <strong>${escapeHtml(fmtMoney(totalAssignedRetailMinor - totalCostMinor))}</strong> (${parsedPct}%).</div>`;
          } else {
            const surplus = -remainingToTargetMinor;
            remainingBannerEl.className = 'purchase-target-remaining-banner is-exceeded';
            remainingBannerEl.innerHTML = `<div><strong>تجاوزت الهدف بمقدار +${escapeHtml(fmtMoney(surplus))}.</strong> إجمالي البيع المسعّر <strong>${escapeHtml(fmtMoney(totalAssignedRetailMinor))}</strong> (ربح متوقع ${escapeHtml(fmtMoney(totalAssignedRetailMinor - totalCostMinor))}).</div>`;
          }
        }
      }

      groupSnapshots.forEach((snap) => {
        const metaEl = snap.section.querySelector(`[data-group-meta="${snap.index}"]`);
        if (!metaEl) return;
        const chips = [];

        if (snap.isNew) {
          const comboCount = snap.plan?.combinations?.length ?? 0;
          chips.push(`<span class="purchase-meta-chip-actual" style="border-color:var(--accent);color:var(--accent);">منتج جديد يُنشأ مع الفاتورة · <strong>${comboCount} تركيبة</strong></span>`);
        } else if (snap.product) {
          const actualWac = computeProductActualWac(snap.product.variants);
          const pricing = summarizeProductPricing(snap.product);
          chips.push(`<span class="purchase-meta-chip-actual">الجملة الفعلي بالمخزن: <strong>${actualWac && BigInt(actualWac.amount)> 0n ? escapeHtml(money(actualWac)) : 'بانتظار أول شراء'}</strong></span>`);
          chips.push(`<span class="purchase-meta-chip-actual">سعر البيع الفعلي الحالي: <strong>${!pricing.allUnpriced ? escapeHtml(pricing.labelText) : 'غير مسعّر بعد'}</strong></span>`);
        }

        if (snap.retailInvalid) {
          chips.push('<span class="purchase-meta-chip-actual" style="border-color:var(--danger-ink);color:var(--danger-ink);">أدخل سعر بيع أكبر من صفر أو اتركه فارغًا</span>');
        } else if (snap.hasGroupRetail && snap.unitCostMinor) {
          const unitProfit = snap.unitRetailMinor - snap.unitCostMinor;
          const marginPct = (Number((unitProfit * 1000n) / snap.unitCostMinor) / 10).toFixed(1);
          const color = unitProfit < 0n ? 'var(--danger-ink)' : 'var(--success-ink)';
          chips.push(`<span class="purchase-meta-chip-actual" style="color:${color};border-color:${color};">ربح القطعة: <strong>${escapeHtml(fmtMoney(unitProfit))} (${marginPct}%)</strong>${unitProfit < 0n ? ' · أقل من الجملة!' : ''}</span>`);
        }

        if (snap.groupQty> 0n) {
          chips.push(`<span class="purchase-meta-chip-actual">المستلم: <strong>${snap.groupQty.toString()} قطعة</strong> · جملة الموديل: <strong>${escapeHtml(fmtMoney(snap.groupCostTotalMinor))}</strong>${snap.hasGroupRetail ? ` · بيع الموديل: <strong style="color:var(--purple);">${escapeHtml(fmtMoney(snap.groupRetailTotalMinor))}</strong>` : ''}</span>`);
        }

        let targetSuggestBtn = '';
        if (activeTargetValid && targetSalesMinor> 0n && remainingToTargetMinor> 0n && snap.groupQty> 0n && !snap.hasGroupRetail) {
          const suggestedUnitMinor = (remainingToTargetMinor + snap.groupQty - 1n) / snap.groupQty;
          const suggestedDec = decimalPrice({ amount: suggestedUnitMinor.toString(), decimals });
          const btnLabel = snap.groupQty === 1n
            ? `تسعير بـ ${suggestedDec} ${currency} (يغلق المتبقي للهدف)`
            : `تسعير بـ ${suggestedDec} ${currency} للقطعة (يغطي المتبقي ${fmtMoney(remainingToTargetMinor)})`;
          targetSuggestBtn = `<button type="button" class="date-preset-chip fill-group-to-target" data-suggest-decimal="${escapeHtml(suggestedDec)}">${escapeHtml(btnLabel)}</button>`;
        }

        metaEl.innerHTML = `<div class="purchase-model-meta-pills">${chips.join('')}</div>${targetSuggestBtn}`;
      });

      const paidInput = form.querySelector('#purchase-paid-input');
      if (currentPayMode === 'FULL_CASH') {
        paidInput.value = totalFormatted;
        paidInput.readOnly = true;
      } else if (currentPayMode === 'FULL_CREDIT') {
        paidInput.value = '0';
        paidInput.readOnly = true;
      } else {
        paidInput.readOnly = false;
      }

      let paidMinor = 0n;
      try {
        paidMinor = BigInt(toMinor(paidInput.value || '0', decimals));
      } catch { /* invalid paid input keeps zero */ }

      const remainingMinor = totalCostMinor> paidMinor ? totalCostMinor - paidMinor : 0n;
      const remainingFormatted = decimalPrice({ amount: remainingMinor.toString(), decimals });
      form.querySelector('#invoice-remaining-text').textContent = `${remainingFormatted} ${currency}`;
    };

    // Pay Mode Toggle
    form.querySelectorAll('[data-pay-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        form.querySelectorAll('[data-pay-mode]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        currentPayMode = btn.dataset.payMode;
        updatePurchaseTotal();
      });
    });

    form.querySelector('#purchase-paid-input')?.addEventListener('input', () => {
      let totalMinor = 0n;
      try { totalMinor = BigInt(toMinor(form.querySelector('#purchase-total-hidden').value || '0', decimals)); } catch { /* keep zero */ }
      let paidMinor = 0n;
      try { paidMinor = BigInt(toMinor(form.querySelector('#purchase-paid-input').value || '0', decimals)); } catch { /* keep zero */ }
      const rem = totalMinor> paidMinor ? totalMinor - paidMinor : 0n;
      form.querySelector('#invoice-remaining-text').textContent = `${decimalPrice({ amount: rem.toString(), decimals })} ${currency}`;
    });

    form.querySelector('#purchase-target-enabled')?.addEventListener('change', (e) => {
      updatePurchaseTotal();
      if (e.target.checked) {
        const pctInput = form.querySelector('#purchase-target-percent');
        if (pctInput && !pctInput.value) pctInput.focus();
      }
    });

    form.querySelector('#purchase-target-percent')?.addEventListener('input', updatePurchaseTotal);

    form.querySelectorAll('[data-target-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chk = form.querySelector('#purchase-target-enabled');
        const pctInput = form.querySelector('#purchase-target-percent');
        if (chk) chk.checked = true;
        if (pctInput) pctInput.value = btn.dataset.targetPreset ?? '';
        updatePurchaseTotal();
      });
    });

    const renderGroup = (section) => {
      const index = section.dataset.purchaseGroup;
      const gs = ensureGroupState(index);
      syncGroupRequiredFields(section);
      const gridEl = section.querySelector('.purchase-variant-grid');
      if (!gridEl) return;

      if (gs.mode === 'NEW') {
        const plan = buildInlineProductPlan(section, gs);
        refreshCartonBoxSummary(section, gs, plan);
        const inlineOptBox = section.querySelector(`[data-inline-options-box="${index}"]`);
        if (inlineOptBox) inlineOptBox.hidden = !gs.cartonMatrixOpen;
        gridEl.hidden = !gs.cartonMatrixOpen;
        if (plan.duplicateOptionName) {
          gridEl.innerHTML = '<div style="padding:var(--sp-8);border-radius:var(--r-control);color:var(--danger-ink);font-size:var(--fs-12);">لا يمكن تكرار نفس اسم الخيار مرتين.</div>';
          return;
        }
        if (plan.incompleteOption) {
          gridEl.innerHTML = '<div style="padding:var(--sp-8);border-radius:var(--r-control);color:var(--muted);font-size:var(--fs-12);">أكمل اسم الخيار وقيمه (مفصولة بفاصلة) لتوليد جدول الكميات.</div>';
          return;
        }
        if (plan.overLimit) {
          gridEl.innerHTML = `<div style="padding:var(--sp-8);border-radius:var(--r-control);color:var(--danger-ink);font-size:var(--fs-12);">عدد التركيبات (${plan.comboCount}) يتجاوز الحد الأقصى المسموح به (200 تركيبة). قلّل عدد القيم.</div>`;
          return;
        }
        if (plan.options.length === 2) {
          const [optA, optB] = plan.options;
          const comboMap = new Map(plan.combinations.map((c) => [`${c.attributes[optA.key]}:::${c.attributes[optB.key]}`, c]));
          const canSerie = optB.values.length>= 3;
          gridEl.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);margin-bottom:var(--sp-8);flex-wrap:wrap;">
              <span style="font-size:var(--fs-12);font-weight:var(--fw-semibold);color:var(--muted);">
                كميات التركيبات (${optA.values.length} × ${optB.values.length} = ${plan.combinations.length} تركيبة):
              </span>
              <div style="display:flex;gap:var(--sp-4);flex-wrap:wrap;">
                ${canSerie ? '<button type="button" class="date-preset-chip" data-fill-serie="standard">+1 سيريه كامل</button>' : ''}
                <button type="button" class="date-preset-chip" data-fill-serie="one">+1 لكل التركيبات</button>
                <button type="button" class="date-preset-chip" data-clear-all style="color:var(--danger-ink);">تصفير</button>
              </div>
            </div>
            <div class="table-scroll">
              <table class="simple-quantity-matrix">
                <thead>
                  <tr>
                    <th style="text-align:start;">${escapeHtml(optA.name)} \\ ${escapeHtml(optB.name)}</th>
                    ${optB.values.map((valB) => `<th>${escapeHtml(valB)}</th>`).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${optA.values.map((valA) => `
                    <tr>
                      <td style="text-align:start;font-weight:var(--fw-semibold);">${escapeHtml(valA)}</td>
                      ${optB.values.map((valB) => {
                        const combo = comboMap.get(`${valA}:::${valB}`);
                        if (!combo) return '<td style="color:var(--muted);">-</td>';
                        return `
                          <td>
                            <input type="number" min="0" step="1"
                              data-new-qty-key="${escapeHtml(combo.comboKey)}"
                              data-qty-size="${escapeHtml(valB)}"
                              value="${combo.qty}">
                          </td>
                        `;
                      }).join('')}
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `;
        } else {
          gridEl.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);margin-bottom:var(--sp-8);flex-wrap:wrap;">
              <span style="font-size:var(--fs-12);font-weight:var(--fw-semibold);color:var(--muted);">
                ${plan.options.length ? `كميات التركيبات (${plan.combinations.length} تركيبة):` : 'كمية الصنف المفرد:'}
              </span>
              <div style="display:flex;gap:var(--sp-4);flex-wrap:wrap;">
                <button type="button" class="date-preset-chip" data-fill-serie="one">+1 للكل</button>
                <button type="button" class="date-preset-chip" data-clear-all style="color:var(--danger-ink);">تصفير</button>
              </div>
            </div>
            <div class="table-scroll">
              <table class="simple-quantity-matrix">
                <thead>
                  <tr>
                    <th style="text-align:start;">التركيبة / الصنف</th>
                    <th>الكود</th>
                    <th>الكمية المستلمة</th>
                  </tr>
                </thead>
                <tbody>
                  ${plan.combinations.map((combo) => `
                    <tr>
                      <td style="text-align:start;"><strong>${escapeHtml(combo.label)}</strong></td>
                      <td style="font-family:var(--font-mono);font-size:var(--fs-12);">${escapeHtml(combo.sku)}</td>
                      <td>
                        <input type="number" min="0" step="1"
                          data-new-qty-key="${escapeHtml(combo.comboKey)}"
                          value="${combo.qty}">
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `;
        }
        return;
      }

      gridEl.hidden = false;
      const product = products.find((item) => item.id === section.querySelector(`[name="purchaseProduct_${index}"]`)?.value);
      if (!product) {
        gridEl.innerHTML = '<div style="padding:var(--sp-8);color:var(--muted);font-size:var(--fs-12);">لا يوجد منتج محدد.</div>';
        return;
      }
      const groupSelection = selections.get(index) ?? new Map();
      selections.set(index, groupSelection);
      const matrix = extractProductMatrix(product);
      const variants = matrix.activeVariants;

      if (matrix.isMatrix && matrix.colors.length>= 1 && matrix.sizes.length>= 1) {
        gridEl.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);margin-bottom:var(--sp-8);flex-wrap:wrap;">
            <span style="font-size:var(--fs-12);font-weight:var(--fw-semibold);color:var(--muted);">
              مقاسات الموديل (${matrix.colors.length} ألوان × ${matrix.sizes.length} مقاسات):
            </span>
            <div style="display:flex;gap:var(--sp-4);flex-wrap:wrap;">
              ${matrix.sizes.length>= 3 ? '<button type="button" class="date-preset-chip" data-fill-serie="standard">+1 سيريه كامل (12 زوج)</button>' : ''}
              <button type="button" class="date-preset-chip" data-fill-serie="one">+1 لكل المقاسات</button>
              <button type="button" class="date-preset-chip" data-clear-all style="color:var(--danger-ink);">تصفير</button>
            </div>
          </div>
          <div class="table-scroll">
            <table class="simple-quantity-matrix">
              <thead>
                <tr>
                  <th style="text-align:start;">اللون \\ المقاس</th>
                  ${matrix.sizes.map((s) => `<th>مقاس ${escapeHtml(s)}</th>`).join('')}
                </tr>
              </thead>
              <tbody>
                ${matrix.colors.map((color) => `
                  <tr>
                    <td style="text-align:start;font-weight:var(--fw-semibold);">${escapeHtml(color)}</td>
                    ${matrix.sizes.map((size) => {
                      const variant = matrix.matrixMap.get(`${color}:::${size}`);
                      if (!variant) return '<td style="color:var(--muted);">-</td>';
                      const q = groupSelection.get(variant.id) ?? 0;
                      return `
                        <td>
                          <input type="number" min="0" step="1"
                            data-qty-variant="${variant.id}"
                            data-qty-size="${escapeHtml(size)}"
                            name="purchaseQty_${index}_${variant.id}"
                            value="${q}">
                        </td>
                      `;
                    }).join('')}
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `;
      } else {
        gridEl.innerHTML = `
          <div class="table-scroll">
            <table class="simple-quantity-matrix">
              <thead>
                <tr>
                  <th style="text-align:start;">الصنف</th>
                  <th>الكمية المستلمة</th>
                </tr>
              </thead>
              <tbody>
                ${variants.map((v) => {
                  const q = groupSelection.get(v.id) ?? 0;
                  const label = formatVariantAttributes(product, v.attributes, product.name);
                  return `
                    <tr>
                      <td style="text-align:start;"><strong>${escapeHtml(label)}</strong> (${escapeHtml(v.sku)})</td>
                      <td>
                        <input type="number" min="0" step="1"
                          data-qty-variant="${v.id}"
                          name="purchaseQty_${index}_${v.id}"
                          value="${q}">
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `;
      }
    };

    const applyCopiedProductTemplate = (section, sourceProduct) => {
      if (!section || !sourceProduct) return;
      const index = section.dataset.purchaseGroup;
      const gs = ensureGroupState(index, 'NEW');
      gs.mode = 'NEW';
      gs.useCartonPreset = false;
      gs.cartonMatrixOpen = true;
      gs.newQuantities.clear();
      gs.options = (sourceProduct.options ?? []).length
        ? sourceProduct.options.map((opt) => ({
            name: String(opt.name ?? opt.key ?? '').trim(),
            valuesText: (opt.values ?? []).join('، '),
          }))
        : [];
      const colorOpt = gs.options.find((opt) => isColorOptionName(opt.name));
      gs.colorValuesText = colorOpt ? colorOpt.valuesText : '';
      const colorInput = section.querySelector(`[data-color-values="${index}"]`);
      if (colorInput) colorInput.value = gs.colorValuesText;

      const nameInput = section.querySelector(`[name="newProductName_${index}"]`);
      const skuInput = section.querySelector(`[name="newProductSku_${index}"]`);
      const catSelect = section.querySelector(`[name="newProductCategory_${index}"]`);
      const costInput = section.querySelector(`[name="newPurchaseCost_${index}"]`);
      const retailInput = section.querySelector(`[name="newPurchaseRetailPrice_${index}"]`);

      if (nameInput) nameInput.value = `${sourceProduct.name} - جديد`;
      if (skuInput) skuInput.value = `${sourceProduct.sku.slice(0, 48)}-${Date.now().toString(36).toUpperCase().slice(-4)}`;
      if (catSelect) catSelect.value = sourceProduct.categoryId ?? '';

      const actualWac = computeProductActualWac(sourceProduct.variants ?? []);
      if (costInput && actualWac && BigInt(actualWac.amount)> 0n) {
        costInput.value = decimalPrice(actualWac);
      }
      const pricing = summarizeProductPricing(sourceProduct);
      if (retailInput) {
        retailInput.value = !pricing.allUnpriced && pricing.samePrice && pricing.singlePrice
          ? decimalPrice(pricing.singlePrice)
          : '';
      }

      renderCartonRows(section);
      renderInlineOptionsEditor(section);
      renderGroup(section);
      updatePurchaseTotal();
      if (nameInput) {
        nameInput.focus();
        nameInput.select();
      }
    };

    const firstGroup = root.querySelector('[data-purchase-group]');
    if (copyFromProductId) {
      const sourceProduct = products.find((item) => item.id === copyFromProductId);
      if (sourceProduct) applyCopiedProductTemplate(firstGroup, sourceProduct);
      else {
        renderCartonRows(firstGroup);
        renderInlineOptionsEditor(firstGroup);
        renderGroup(firstGroup);
        updatePurchaseTotal();
      }
    } else {
      renderCartonRows(firstGroup);
      renderInlineOptionsEditor(firstGroup);
      renderGroup(firstGroup);
      syncGroupDefaultRetailPrice(firstGroup);
      updatePurchaseTotal();
    }

    // Listeners for invoice lines
    root.querySelector('#purchase-lines')?.addEventListener('input', (e) => {
      const section = e.target.closest('[data-purchase-group]');
      if (!section) return;
      const idx = section.dataset.purchaseGroup;
      const gs = ensureGroupState(idx);

      if (e.target.matches('[name^="purchaseCost_"], [name^="purchaseRetailPrice_"], [name^="newPurchaseCost_"], [name^="newPurchaseRetailPrice_"]')) {
        updatePurchaseTotal();
        return;
      }
      if (e.target.matches('[name^="newProductName_"], [name^="newProductSku_"]')) {
        renderGroup(section);
        updatePurchaseTotal();
        return;
      }
      if (e.target.matches('[data-opt-name]')) {
        const optIdx = Number(e.target.dataset.optName);
        if (gs.options[optIdx]) {
          gs.options[optIdx].name = e.target.value;
          gs.useCartonPreset = false;
          renderCartonRows(section);
          renderGroup(section);
          updatePurchaseTotal();
        }
        return;
      }
      if (e.target.matches('[data-opt-values]')) {
        const optIdx = Number(e.target.dataset.optValues);
        if (gs.options[optIdx]) {
          gs.options[optIdx].valuesText = e.target.value;
          gs.useCartonPreset = false;
          renderCartonRows(section);
          renderGroup(section);
          updatePurchaseTotal();
        }
        return;
      }
      if (e.target.matches('[data-carton-count]')) {
        const rowIdx = Number(e.target.dataset.cartonCount ?? 0);
        if (gs.cartons[rowIdx]) {
          gs.cartons[rowIdx].count = Math.max(1, Math.floor(Number(e.target.value) || 1));
          applyCartonToGroupState(gs);
          renderInlineOptionsEditor(section);
          renderGroup(section);
          updatePurchaseTotal();
        }
        return;
      }
      if (e.target.matches('[data-color-values]')) {
        gs.colorValuesText = e.target.value;
        if (gs.useCartonPreset) {
          applyCartonToGroupState(gs);
        } else {
          syncColorsIntoOptions(gs);
        }
        renderInlineOptionsEditor(section);
        renderGroup(section);
        updatePurchaseTotal();
        return;
      }
      const newQtyInput = e.target.closest('[data-new-qty-key]');
      if (newQtyInput) {
        const comboKey = newQtyInput.dataset.newQtyKey;
        const qty = Math.max(0, Math.floor(Number(newQtyInput.value) || 0));
        if (qty> 0) gs.newQuantities.set(comboKey, qty);
        else gs.newQuantities.delete(comboKey);
        updatePurchaseTotal();
        return;
      }
      const qtyInput = e.target.closest('[data-qty-variant]');
      if (qtyInput) {
        const varId = qtyInput.dataset.qtyVariant;
        const qty = Math.max(0, Math.floor(Number(qtyInput.value) || 0));
        const groupSel = selections.get(idx) ?? new Map();
        if (qty> 0) groupSel.set(varId, qty);
        else groupSel.delete(varId);
        selections.set(idx, groupSel);
        updatePurchaseTotal();
      }
    });

    root.querySelector('#purchase-lines')?.addEventListener('change', (e) => {
      if (e.target.matches('[data-copy-from-product]')) {
        const section = e.target.closest('[data-purchase-group]');
        const sourceId = e.target.value;
        if (sourceId) {
          const sourceProduct = products.find((item) => item.id === sourceId);
          if (sourceProduct) {
            applyCopiedProductTemplate(section, sourceProduct);
            toast(`تم نسخ مواصفات «${sourceProduct.name}» — عدّل الاسم والكود والكميات فقط`);
          }
        }
        return;
      }
      if (e.target.matches('[name^="purchaseProduct_"]')) {
        const section = e.target.closest('[data-purchase-group]');
        const idx = section.dataset.purchaseGroup;
        selections.set(idx, new Map());
        renderGroup(section);
        syncGroupDefaultRetailPrice(section);
        updatePurchaseTotal();
      }
    });

    root.querySelector('#purchase-lines')?.addEventListener('click', (e) => {
      const section = e.target.closest('[data-purchase-group]');
      if (!section) return;
      const idx = section.dataset.purchaseGroup;
      const gs = ensureGroupState(idx);

      const modeBtn = e.target.closest('[data-group-mode]');
      if (modeBtn && !modeBtn.disabled) {
        gs.mode = modeBtn.dataset.groupMode === 'EXISTING' ? 'EXISTING' : 'NEW';
        if (gs.mode === 'NEW') {
          if (gs.useCartonPreset && !gs.options.length) applyCartonToGroupState(gs);
          renderCartonRows(section);
          renderInlineOptionsEditor(section);
        }
        renderGroup(section);
        if (gs.mode === 'EXISTING') syncGroupDefaultRetailPrice(section);
        updatePurchaseTotal();
        return;
      }

      const incBtn = e.target.closest('[data-carton-inc]');
      if (incBtn) {
        const rowIdx = Number(incBtn.dataset.cartonInc ?? 0);
        if (gs.cartons[rowIdx]) {
          gs.cartons[rowIdx].count = Math.max(1, (Number(gs.cartons[rowIdx].count) || 1) + 1);
          applyCartonToGroupState(gs);
          renderCartonRows(section);
          renderInlineOptionsEditor(section);
          renderGroup(section);
          updatePurchaseTotal();
        }
        return;
      }

      const decBtn = e.target.closest('[data-carton-dec]');
      if (decBtn) {
        const rowIdx = Number(decBtn.dataset.cartonDec ?? 0);
        if (gs.cartons[rowIdx]) {
          gs.cartons[rowIdx].count = Math.max(1, (Number(gs.cartons[rowIdx].count) || 1) - 1);
          applyCartonToGroupState(gs);
          renderCartonRows(section);
          renderInlineOptionsEditor(section);
          renderGroup(section);
          updatePurchaseTotal();
        }
        return;
      }

      if (e.target.closest('[data-add-carton-row]')) {
        const usedTypes = new Set(gs.cartons.map((r) => r.typeId));
        const preferredOrder = ['women', 'kids', 'boys', 'baby', 'pharmacy', 'men'];
        const nextTypeId = preferredOrder.find((id) => !usedTypes.has(id)) ?? 'men';
        gs.cartons.push({ typeId: nextTypeId, cartonSize: 10, count: 1 });
        applyCartonToGroupState(gs);
        renderCartonRows(section);
        renderInlineOptionsEditor(section);
        renderGroup(section);
        updatePurchaseTotal();
        return;
      }

      const removeCartonRowBtn = e.target.closest('[data-remove-carton-row]');
      if (removeCartonRowBtn) {
        const rowIdx = Number(removeCartonRowBtn.dataset.removeCartonRow ?? 0);
        if (gs.cartons.length> 1) {
          gs.cartons.splice(rowIdx, 1);
          applyCartonToGroupState(gs);
          renderCartonRows(section);
          renderInlineOptionsEditor(section);
          renderGroup(section);
          updatePurchaseTotal();
        }
        return;
      }

      const cartonTypeBtn = e.target.closest('[data-carton-type]');
      if (cartonTypeBtn) {
        const rowIdx = Number(cartonTypeBtn.dataset.cartonRow ?? 0);
        if (gs.cartons[rowIdx]) {
          gs.cartons[rowIdx].typeId = cartonTypeBtn.dataset.cartonType;
          applyCartonToGroupState(gs);
          renderCartonRows(section);
          renderInlineOptionsEditor(section);
          renderGroup(section);
          updatePurchaseTotal();
        }
        return;
      }

      const cartonSizeBtn = e.target.closest('[data-carton-size]');
      if (cartonSizeBtn) {
        const rowIdx = Number(cartonSizeBtn.dataset.cartonRow ?? 0);
        if (gs.cartons[rowIdx]) {
          gs.cartons[rowIdx].cartonSize = Number.parseInt(cartonSizeBtn.dataset.cartonSize ?? '10', 10);
          applyCartonToGroupState(gs);
          renderCartonRows(section);
          renderInlineOptionsEditor(section);
          renderGroup(section);
          updatePurchaseTotal();
        }
        return;
      }

      const quickColorBtn = e.target.closest('[data-quick-color]');
      if (quickColorBtn) {
        const targetColor = String(quickColorBtn.dataset.quickColor ?? '').trim();
        if (targetColor) {
          const currentColors = parseOptionValues(gs.colorValuesText);
          const normTarget = targetColor.toLowerCase();
          const exists = currentColors.some((c) => c.toLowerCase() === normTarget);
          const nextColors = exists
            ? currentColors.filter((c) => c.toLowerCase() !== normTarget)
            : [...currentColors, targetColor];
          gs.colorValuesText = nextColors.join('، ');
          const colorInput = section.querySelector(`[data-color-values="${idx}"]`);
          if (colorInput) colorInput.value = gs.colorValuesText;
          if (gs.useCartonPreset) {
            applyCartonToGroupState(gs);
          } else {
            syncColorsIntoOptions(gs);
          }
          renderInlineOptionsEditor(section);
          renderGroup(section);
          updatePurchaseTotal();
        }
        return;
      }

      if (e.target.closest('[data-carton-toggle-matrix]')) {
        gs.cartonMatrixOpen = !gs.cartonMatrixOpen;
        syncGroupRequiredFields(section);
        renderInlineOptionsEditor(section);
        renderGroup(section);
        updatePurchaseTotal();
        return;
      }

      const inlineCatBtn = e.target.closest('[data-inline-category-btn]');
      if (inlineCatBtn) {
        const targetSelect = section.querySelector(`[name="newProductCategory_${idx}"]`);
        showCategoryModal((created) => {
          if (targetSelect && created?.id) targetSelect.value = created.id;
        });
        return;
      }

      const optPresetBtn = e.target.closest('[data-opt-preset]');
      if (optPresetBtn) {
        const preset = optPresetBtn.dataset.optPreset;
        if (preset === 'single') {
          gs.useCartonPreset = false;
          gs.colorValuesText = '';
          const colorInput = section.querySelector(`[data-color-values="${idx}"]`);
          if (colorInput) colorInput.value = '';
          gs.options = [];
          gs.newQuantities = new Map([['__SINGLE__', 1]]);
        }
        renderCartonRows(section);
        renderInlineOptionsEditor(section);
        renderGroup(section);
        updatePurchaseTotal();
        return;
      }

      if (e.target.closest('[data-opt-add]')) {
        if (gs.options.length>= 6) {
          toast('الحد الأقصى للخيارات في النموذج هو 6 خيارات', 'error');
          return;
        }
        gs.useCartonPreset = false;
        gs.options.push({ name: '', valuesText: '' });
        renderCartonRows(section);
        renderInlineOptionsEditor(section);
        renderGroup(section);
        updatePurchaseTotal();
        return;
      }

      const optRemoveBtn = e.target.closest('[data-opt-remove]');
      if (optRemoveBtn) {
        const optIdx = Number(optRemoveBtn.dataset.optRemove);
        gs.useCartonPreset = false;
        gs.options.splice(optIdx, 1);
        gs.newQuantities.clear();
        renderCartonRows(section);
        renderInlineOptionsEditor(section);
        renderGroup(section);
        updatePurchaseTotal();
        return;
      }

      const suggestBtn = e.target.closest('.fill-group-to-target');
      if (suggestBtn) {
        const retailFieldName = gs.mode === 'NEW' ? `newPurchaseRetailPrice_${idx}` : `purchaseRetailPrice_${idx}`;
        const retailInput = section.querySelector(`[name="${retailFieldName}"]`);
        if (retailInput) {
          retailInput.value = suggestBtn.dataset.suggestDecimal ?? '';
          updatePurchaseTotal();
        }
        return;
      }

      if (e.target.closest('.remove-purchase-group')) {
        if (root.querySelectorAll('[data-purchase-group]').length> 1) {
          selections.delete(idx);
          groupStates.delete(String(idx));
          section.remove();
          updatePurchaseTotal();
        } else {
          toast('يجب أن تحتوي الفاتورة على موديل واحد على الأقل', 'error');
        }
        return;
      }

      if (e.target.closest('[data-fill-serie="standard"]')) {
        if (gs.mode === 'NEW') {
          const plan = buildInlineProductPlan(section, gs);
          const axis2Values = plan.options[1]?.values ?? [];
          section.querySelectorAll('[data-new-qty-key]').forEach((inp) => {
            const w = computeSerieWeight(axis2Values, inp.dataset.qtySize, 'standard');
            const next = (Number(inp.value) || 0) + w;
            inp.value = String(next);
            gs.newQuantities.set(inp.dataset.newQtyKey, next);
          });
        } else {
          const product = products.find((item) => item.id === section.querySelector(`[name="purchaseProduct_${idx}"]`)?.value);
          const matrix = product ? extractProductMatrix(product) : { sizes: [] };
          const groupSel = selections.get(idx) ?? new Map();
          section.querySelectorAll('[data-qty-variant]').forEach((inp) => {
            const w = computeSerieWeight(matrix.sizes, inp.dataset.qtySize, 'standard');
            const next = (Number(inp.value) || 0) + w;
            inp.value = String(next);
            groupSel.set(inp.dataset.qtyVariant, next);
          });
          selections.set(idx, groupSel);
        }
        updatePurchaseTotal();
        return;
      }

      if (e.target.closest('[data-fill-serie="one"]')) {
        if (gs.mode === 'NEW') {
          section.querySelectorAll('[data-new-qty-key]').forEach((inp) => {
            const next = (Number(inp.value) || 0) + 1;
            inp.value = String(next);
            gs.newQuantities.set(inp.dataset.newQtyKey, next);
          });
        } else {
          const groupSel = selections.get(idx) ?? new Map();
          section.querySelectorAll('[data-qty-variant]').forEach((inp) => {
            const next = (Number(inp.value) || 0) + 1;
            inp.value = String(next);
            groupSel.set(inp.dataset.qtyVariant, next);
          });
          selections.set(idx, groupSel);
        }
        updatePurchaseTotal();
        return;
      }

      if (e.target.closest('[data-clear-all]')) {
        if (gs.mode === 'NEW') {
          gs.newQuantities.clear();
          section.querySelectorAll('[data-new-qty-key]').forEach((inp) => {
            inp.value = '0';
          });
        } else {
          selections.set(idx, new Map());
          section.querySelectorAll('[data-qty-variant]').forEach((inp) => {
            inp.value = '0';
          });
        }
        updatePurchaseTotal();
      }
    });

    const addGroup = (mode) => {
      const newIdx = ++groupIndex;
      root.querySelector('#purchase-lines').insertAdjacentHTML('beforeend', groupMarkup(newIdx, mode));
      const newSection = root.querySelector(`[data-purchase-group="${newIdx}"]`);
      renderCartonRows(newSection);
      renderInlineOptionsEditor(newSection);
      renderGroup(newSection);
      syncGroupDefaultRetailPrice(newSection);
      updatePurchaseTotal();
    };

    root.querySelector('#add-purchase-new-product')?.addEventListener('click', () => addGroup('NEW'));
    root.querySelector('#add-purchase-product')?.addEventListener('click', () => addGroup('EXISTING'));
  };
  const expectedKey = currentPurchasesFilterKey();
  if (state.purchasesKey !== expectedKey) {
    void fetchPurchasesHistory(0, false);
  }

  document.querySelector('#new-purchase')?.addEventListener('click', () => purchase());
  document.querySelector('#new-category')?.addEventListener('click', () => showCategoryModal());
  document.querySelector('#open-development-reset')?.addEventListener('click', showDevelopmentResetModal);
  document.querySelector('#toggle-archived-suppliers')?.addEventListener('click', async () => {
    state.showArchivedSuppliers = !state.showArchivedSuppliers;
    await loadData(state.data.selectedStoreId);
    render();
  });
  document.querySelectorAll('.edit-supplier-btn').forEach((button) => button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const supplier = (state.data.suppliers ?? []).find((s) => s.id === button.dataset.supplier);
    if (!supplier) return;
    supplierModal(
      `<label>اسم التاجر<input name="name" required minlength="2" maxlength="120" value="${escapeHtml(supplier.name)}"></label>
       <label>رقم الهاتف<input name="phone" maxlength="40" type="tel" value="${escapeHtml(supplier.phone ?? '')}"></label>
       <label>ملاحظات<input name="notes" maxlength="500" value="${escapeHtml(supplier.notes ?? '')}"></label>`,
      'edit-supplier-form',
      `/api/suppliers/${encodeURIComponent(supplier.id)}`,
      (d) => d,
      'تم تحديث بيانات التاجر بنجاح',
      'PATCH',
    );
  }));
  document.querySelectorAll('.edit-purchase-meta').forEach((button) => button.addEventListener('click', () => {
    const { purchase: foundPurchase } = findLoadedPurchase(button.dataset.purchaseId);
    if (!foundPurchase) return;
    const isOpeningDebt = Boolean(foundPurchase.isOpeningDebt || foundPurchase.entryKind === 'OPENING_DEBT');
    if (isOpeningDebt) {
      showEditOpeningDebtModal(foundPurchase);
      return;
    }
    supplierModal(
      `<label>رقم الفاتورة<input name="invoiceNumber" maxlength="80" value="${escapeHtml(foundPurchase.invoiceNumber ?? '')}" placeholder="رقم فاتورة التاجر"></label>
       <label>نسبة الربح المستهدفة % (اختياري)<input name="targetProfitPercent" type="number" min="0" max="100000" step="0.5" value="${foundPurchase.targetProfitPercent ?? ''}"></label>
       <label>ملاحظات الفاتورة<input name="notes" maxlength="500" value="${escapeHtml(foundPurchase.notes ?? '')}"></label>`,
      'edit-purchase-meta-form',
      `/api/purchases/${encodeURIComponent(foundPurchase.id)}`,
      (data) => ({
        invoiceNumber: String(data.invoiceNumber ?? '').trim() || null,
        notes: String(data.notes ?? '').trim() || null,
        targetProfitPercent: String(data.targetProfitPercent ?? '').trim() === '' ? null : Number(data.targetProfitPercent),
      }),
      'تم تعديل بيانات فاتورة الشراء بنجاح',
      'PATCH',
    );
  }));
  document.querySelectorAll('.edit-supplier-payment').forEach((button) => button.addEventListener('click', () => {
    const { purchase: foundPurchase } = findLoadedPurchase(button.dataset.purchaseId);
    const payment = foundPurchase?.payments?.find((p) => p.id === button.dataset.paymentId);
    if (!foundPurchase || !payment) return;
    const decimals = currencyDecimals(state.data.company.currency);
    const currentDec = decimalPrice(payment.amount);
    const maxMinor = BigInt(foundPurchase.remainingAmount.amount) + BigInt(payment.amount.amount);
    const methodOptions = [
      ['CASH', 'نقدي (الدرج النقدي)'],
      ['BANK_TRANSFER', 'تحويل بنكي'],
      ['CARD', 'بطاقة بنكية'],
      ['MOBILE', 'محفظة إلكترونية'],
    ].map(([code, label]) => `<option value="${code}" ${code === payment.paymentMethod ? 'selected' : ''}>${label}</option>`).join('');
    supplierModal(
      `<p>المبلغ الحالي للدفعة: <strong>${money(payment.amount)}</strong> · الحد الأقصى المسموح على الفاتورة: <strong>${money({ amount: maxMinor.toString(), currency: state.data.company.currency, decimals })}</strong></p>
       <label>المبلغ الجديد (${state.data.company.currency})<input name="amount" inputmode="decimal" value="${escapeHtml(currentDec)}" required autofocus></label>
       <label>طريقة السداد<select name="paymentMethod">${methodOptions}</select></label>
       <label>رقم مرجعي (اختياري)<input name="referenceNumber" maxlength="80" value="${escapeHtml(payment.referenceNumber ?? '')}"></label>
       <input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`,
      'edit-payment-form',
      `/api/purchases/${encodeURIComponent(foundPurchase.id)}/payments/${encodeURIComponent(payment.id)}`,
      (data) => ({ ...data, amount: toMinor(data.amount, decimals) }),
      'تم تعديل الدفعة وتحديث رصيد التاجر والدرج والحسابات بنجاح',
      'PATCH',
      {
        confirmBeforeSubmit: (payload) => confirmBankTransferIfInsufficient(
          payload.paymentMethod,
          payload.amount,
          payment.paymentMethod === 'BANK_TRANSFER' ? BigInt(payment.amount.amount) : 0n,
        ),
      },
    );
  }));
  document.querySelectorAll('.delete-supplier-payment').forEach((button) => button.addEventListener('click', async () => {
    const purchaseId = button.dataset.purchaseId;
    const paymentId = button.dataset.paymentId;
    if (!purchaseId || !paymentId) return;
    button.disabled = true;
    try {
      await api(`/api/purchases/${encodeURIComponent(purchaseId)}/payments/${encodeURIComponent(paymentId)}`, {
        method: 'DELETE',
        body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
      });
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      render();
      toast('تم إلغاء الدفعة ورد المبلغ وتحديث رصيد التاجر والحسابات بنجاح');
    } catch (error) {
      toast(error.message, 'error');
      button.disabled = false;
    }
  }));
  document.querySelectorAll('.toggle-supplier-archive').forEach((button) => button.addEventListener('click', async (event) => {
    event.preventDefault();
    button.disabled = true;
    try {
      await api(`/api/suppliers/${encodeURIComponent(button.dataset.supplier)}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: button.dataset.active === '1' }),
      });
      await loadData(state.data.selectedStoreId);
      render();
      toast(button.dataset.active === '1' ? 'تم أرشفة التاجر مع الاحتفاظ بفواتيره' : 'تمت إعادة تفعيل التاجر');
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  }));
  if (state.pendingOrderAgainProductId) {
    const productId = state.pendingOrderAgainProductId;
    state.pendingOrderAgainProductId = null;
    purchase('', productId);
  } else if (state.pendingCopyProductId) {
    const copyId = state.pendingCopyProductId;
    state.pendingCopyProductId = null;
    purchase('', '', copyId);
  }
  document.querySelectorAll('.view-model-sizes-btn').forEach((button) => button.addEventListener('click', () => {
    const purchaseId = button.dataset.purchaseId;
    const modelKey = button.dataset.modelKey;
    const { purchase: foundPurchase, supplier } = findLoadedPurchase(purchaseId);
    if (!foundPurchase) return;
    const groups = groupPurchaseItemsByModel(foundPurchase, state.data.products);
    const group = groups.find((g) => g.key === modelKey);
    if (group) showPurchaseModelVariantsModal(group, foundPurchase, supplier);
  }));
  document.querySelectorAll('.print-purchase-labels').forEach((button) => button.addEventListener('click', () => {
    const { purchase: purchaseRecord } = findLoadedPurchase(button.dataset.purchaseId);
    if (purchaseRecord) showBarcodeLabelsModal({ purchase: purchaseRecord });
  }));
  document.querySelectorAll('.return-supplier-item').forEach((button) => button.addEventListener('click', () => {
    const { purchase: foundPurchase } = findLoadedPurchase(button.dataset.purchase);
    const line = foundPurchase?.items.find((item) => item.id === button.dataset.item);
    if (!line) return;
    supplierModal(`<p>${escapeHtml(line.productName)} \u00b7 \u0627\u0644\u0643\u0645\u064a\u0629 \u0627\u0644\u0645\u062a\u0627\u062d\u0629 \u0644\u0644\u0625\u0631\u062c\u0627\u0639: <strong>${line.returnableQuantity}</strong>. \u064a\u064f\u062d\u0633\u0628 \u0631\u0635\u064a\u062f \u0627\u0644\u062a\u0627\u062c\u0631 \u0628\u0633\u0639\u0631 \u0627\u0644\u0641\u0627\u062a\u0648\u0631\u0629.</p><label>\u0627\u0644\u0643\u0645\u064a\u0629 \u0627\u0644\u0645\u0631\u0627\u062f \u0625\u0631\u062c\u0627\u0639\u0647\u0627<input name="quantity" type="number" min="1" max="${line.returnableQuantity}" step="1" value="1" required></label><input type="hidden" name="storeId" value="${state.data.selectedStoreId}"><input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`, 'supplier-return-form', `/api/purchases/${foundPurchase.id}/returns`, (data) => ({ idempotencyKey: data.idempotencyKey, storeId: data.storeId, items: [{ purchaseItemId: line.id, quantity: data.quantity }] }), '\u062a\u0645 \u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u0645\u0631\u062a\u062c\u0639 \u0648\u062a\u062d\u062f\u064a\u062b \u0627\u0644\u0645\u062e\u0632\u0648\u0646 \u0648\u0631\u0635\u064a\u062f \u0627\u0644\u062a\u0627\u062c\u0631');
  }));
  document.querySelectorAll('.pay-purchase').forEach((button) => button.addEventListener('click', () => {
    const decimals = currencyDecimals(state.data.company.currency), digits = BigInt(button.dataset.remaining).toString().padStart(decimals + 1, '0');
    const maxAmount = decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : digits;
    supplierModal(`<p>المتبقي: <strong>${money({ amount: button.dataset.remaining, currency: state.data.company.currency, decimals })}</strong></p><label>مبلغ السداد<input name="amount" inputmode="decimal" max="${maxAmount}" required></label><label>طريقة السداد<select name="paymentMethod"><option value="CASH">نقدي</option><option value="BANK_TRANSFER">تحويل بنكي</option><option value="CARD">بطاقة</option><option value="MOBILE">محفظة</option></select></label><label>رقم مرجعي<input name="referenceNumber" maxlength="80"></label><input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`, 'payment-form', `/api/purchases/${button.dataset.purchase}/payments`, (data) => ({ ...data, amount: toMinor(data.amount, currencyDecimals(state.data.company.currency)) }), 'تم حفظ الحركة في سجل التاجر', 'POST', {
      confirmBeforeSubmit: (payload) => confirmBankTransferIfInsufficient(payload.paymentMethod, payload.amount),
    });
  }));
  document.querySelectorAll('.collect-supplier-refund').forEach((button) => button.addEventListener('click', () => {
    const decimals = currencyDecimals(state.data.company.currency);
    const creditMinor = BigInt(button.dataset.credit ?? '0');
    const digits = creditMinor.toString().padStart(decimals + 1, '0');
    const defaultVal = decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : digits;
    supplierModal(
      `<p>رصيد مستحق لصالح المحل عند التاجر <strong>${escapeHtml(button.dataset.supplierName ?? '')}</strong>: <strong>${money({ amount: creditMinor.toString(), currency: state.data.company.currency, decimals })}</strong></p>
       <label>المبلغ المسترد (${state.data.company.currency})<input name="amount" inputmode="decimal" value="${defaultVal}" required></label>
       <label>حساب الإيداع<select name="paymentMethod"><option value="CASH">الدرج النقدي</option><option value="CASH_SAFE">الخزينة</option><option value="BANK_TRANSFER">المحفظة</option></select></label>
       <label>رقم مرجعي (اختياري)<input name="referenceNumber" maxlength="80"></label>
       <label>ملاحظات (اختياري)<input name="notes" maxlength="300"></label>
       <input type="hidden" name="storeId" value="${state.data.selectedStoreId}">
       <input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`,
      'supplier-refund-form',
      `/api/suppliers/${button.dataset.supplier}/refunds`,
      (data) => ({ ...data, amount: toMinor(data.amount, currencyDecimals(state.data.company.currency)) }),
      'تم تسجيل استلام المبلغ المسترد من التاجر بنجاح',
    );
  }));

  document.querySelectorAll('[data-sup-preset]').forEach((btn) => btn.addEventListener('click', () => {
    const preset = btn.dataset.supPreset;
    const range = computeHistoryPresetRange(preset, 'weekSunday');
    state.supplierDatePreset = preset;
    state.supplierFrom = range.from;
    state.supplierTo = range.to;
    state.purchasesHistory = null;
    state.purchasesKey = null;
    void fetchPurchasesHistory(0, false);
  }));

  document.querySelector('#supplier-date-filter')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    const search = String(fd.get('search') ?? '').trim();
    const from = String(fd.get('from') ?? '').trim();
    const to = String(fd.get('to') ?? '').trim();
    if ((from && !to) || (!from && to)) {
      toast('يجب تحديد تاريخي البداية والنهاية معاً أو تركهما فارغين', 'error');
      return;
    }
    if (from && to && from> to) {
      toast('تاريخ البداية لازم يكون قبل تاريخ النهاية', 'error');
      return;
    }
    state.supplierSearch = search;
    state.supplierFrom = from;
    state.supplierTo = to;
    state.supplierDatePreset = (!from && !to) ? 'all' : syncPresetWithDates(null, from, to, ['all', 'today', 'week', 'month', 'year'], 'weekSunday', 'all');
    state.purchasesHistory = null;
    state.purchasesKey = null;
    void fetchPurchasesHistory(0, false);
  });

  document.querySelector('.reset-sup-filter')?.addEventListener('click', () => {
    state.supplierDatePreset = 'all';
    state.supplierSearch = '';
    state.supplierFrom = '';
    state.supplierTo = '';
    state.purchasesHistory = null;
    state.purchasesKey = null;
    void fetchPurchasesHistory(0, false);
  });

  document.querySelector('#new-opening-debt')?.addEventListener('click', () => {
    showOpeningDebtModal();
  });

  document.querySelector('#purchases-history-more')?.addEventListener('click', (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    const currentLength = (state.purchasesHistory ?? []).length;
    void fetchPurchasesHistory(currentLength, true, button);
  });
}

function showEditOpeningDebtModal(purchase) {
  const root = getModalRoot();
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const currentAmountDec = decimalPrice(purchase.totalAmount);
  const currentDate = String(purchase.purchasedAt ?? '').slice(0, 10) || localDateIso();
  const paidMinor = BigInt(purchase.paidAmount?.amount ?? 0);
  const idempotencyKey = crypto.randomUUID();

  root.innerHTML = `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="edit-opening-debt-title"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">تعديل المديونية الافتتاحية</span><h2 id="edit-opening-debt-title">تعديل المديونية (${escapeHtml(purchase.invoiceNumber || '')})</h2><p>${paidMinor> 0n ? `المسدد بالفعل لهذا السجل: ${money(purchase.paidAmount)} — لا يمكن تقليل القيمة عن المسدد.` : 'عدّل قيمة المديونية أو التاريخ أو المرجع والملاحظات مع تحديث القيد المحاسبي تلقائيًا.'}</p></div><button type="button" class="modal-close" data-close-edit-odebt aria-label="إغلاق">×</button></div><form id="edit-opening-debt-form" class="form-stack modal-form"><label>قيمة المديونية الافتتاحية (${escapeHtml(currency)})<input name="amount" inputmode="decimal" value="${escapeHtml(currentAmountDec)}" required></label><div class="form-grid"><label>تاريخ المديونية<input type="date" name="entryDate" value="${escapeHtml(currentDate)}" required></label><label>رقم المرجع<input name="invoiceNumber" maxlength="80" value="${escapeHtml(purchase.invoiceNumber ?? '')}"></label></div><label>ملاحظات المديونية<input name="notes" maxlength="500" value="${escapeHtml(purchase.notes ?? '')}"></label><div class="modal-actions"><button type="button" class="button button-secondary" data-close-edit-odebt>إلغاء</button><button type="submit" class="button button-primary">حفظ التعديلات</button></div></form></section></div>`;

  const closeModal = () => {
    root.innerHTML = '';
  };
  root.querySelectorAll('[data-close-edit-odebt]').forEach((btn) => btn.addEventListener('click', closeModal));

  const form = root.querySelector('#edit-opening-debt-form');
  let isSubmitting = false;
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    const fd = new FormData(event.currentTarget);
    let amountMinor;
    try {
      amountMinor = toMinor(String(fd.get('amount') ?? '').trim(), decimals);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'قيمة المديونية غير صالحة', 'error');
      return;
    }
    if (BigInt(amountMinor) <= 0n) {
      toast('قيمة المديونية يجب أن تكون أكبر من صفر', 'error');
      return;
    }

    isSubmitting = true;
    const submitBtn = form.querySelector('[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      await api(`/api/suppliers/opening-debt/${encodeURIComponent(purchase.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          idempotencyKey,
          amount: amountMinor,
          entryDate: String(fd.get('entryDate') || currentDate),
          invoiceNumber: String(fd.get('invoiceNumber') ?? '').trim() || null,
          notes: String(fd.get('notes') ?? '').trim() || null,
        }),
      });
      closeModal();
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      render();
      toast('تم تعديل المديونية الافتتاحية بنجاح');
    } catch (error) {
      isSubmitting = false;
      if (submitBtn) submitBtn.disabled = false;
      toast(error.message, 'error');
    }
  });
}

function showOpeningDebtModal() {
  if (state.data.hasOpeningSupplierDebts) {
    toast('تم تسجيل الديون الافتتاحية لهذا الفرع مسبقًا — يمكنك تعديل أي مديونية من القائمة مباشرة', 'error');
    return;
  }
  const root = getModalRoot();
  const activeSuppliers = (state.data.suppliers ?? []).filter((s) => s.isActive !== false);
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const today = localDateIso();
  const defaultMode = activeSuppliers.length> 0 ? 'EXISTING' : 'NEW';
  let rowSeq = 0;

  root.innerHTML = `<div class="modal-backdrop"><section class="modal-card product-variants-modal" role="dialog" aria-modal="true" aria-labelledby="opening-debt-modal-title"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">أرصدة التجار الافتتاحية (مرة واحدة)</span><h2 id="opening-debt-modal-title">إضافة الديون الافتتاحية للتجار</h2><p>تسجَّل الديون الافتتاحية للتجار مرة واحدة عند بدء النظام (بدون فواتير)، ويمكنك إضافة جميع التجار في هذه القائمة وتعديل أي مديونية لاحقًا.</p></div><button type="button" class="modal-close" data-close-opening-debt aria-label="إغلاق">×</button></div><form id="opening-debt-form" class="form-stack modal-form"><label>تاريخ الديون الافتتاحية<input type="date" name="entryDate" value="${today}" required></label><div id="opening-debt-rows" class="form-stack"></div><div><button type="button" class="button button-secondary button-sm" id="add-opening-debt-row">${icon('plus', 14)} إضافة تاجر آخر للقائمة</button></div><div class="modal-actions"><button type="button" class="button button-secondary" data-close-opening-debt>إلغاء</button><button type="submit" class="button button-primary">حفظ الديون الافتتاحية</button></div></form></section></div>`;

  const closeModal = () => {
    root.innerHTML = '';
  };
  root.querySelectorAll('[data-close-opening-debt]').forEach((btn) => btn.addEventListener('click', closeModal));

  const rowsWrap = root.querySelector('#opening-debt-rows');
  const form = root.querySelector('#opening-debt-form');

  const syncRowControls = () => {
    const allRows = [...(rowsWrap?.querySelectorAll('.opening-debt-row') ?? [])];
    for (const rowEl of allRows) {
      const removeBtn = rowEl.querySelector('[data-remove-odebt-row]');
      if (removeBtn) removeBtn.hidden = allRows.length <= 1;
    }
  };

  const appendDebtRow = () => {
    rowSeq += 1;
    const rowId = `odebt_row_${rowSeq}`;
    const card = document.createElement('div');
    card.className = 'opening-debt-row';
    card.style.cssText = 'padding:var(--sp-12) var(--sp-12);border:1px solid var(--line);border-radius:var(--r-card);background:var(--surface-soft);display:grid;gap:var(--sp-8);';
    card.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);flex-wrap:wrap;">
        <div style="display:flex;gap:var(--sp-12);align-items:center;flex-wrap:wrap;">
          <label style="display:flex;gap:var(--sp-4);align-items:center;margin:0;"><input type="radio" name="${rowId}_mode" value="EXISTING" style="width:auto;height:auto;margin:0;" ${defaultMode === 'EXISTING' ? 'checked' : ''} ${activeSuppliers.length === 0 ? 'disabled' : ''}> تاجر مسجل</label>
          <label style="display:flex;gap:var(--sp-4);align-items:center;margin:0;"><input type="radio" name="${rowId}_mode" value="NEW" style="width:auto;height:auto;margin:0;" ${defaultMode === 'NEW' ? 'checked' : ''}> تاجر جديد</label>
        </div>
        <button type="button" class="button button-secondary button-sm" data-remove-odebt-row>حذف</button>
      </div>
      <div data-odebt-existing ${defaultMode === 'EXISTING' ? '' : 'hidden'}>
        <label>التاجر<select data-odebt-supplier>${activeSuppliers.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}</select></label>
      </div>
      <div data-odebt-new class="form-grid" ${defaultMode === 'NEW' ? '' : 'hidden'}>
        <label>اسم التاجر الجديد<input data-odebt-new-name maxlength="120" placeholder="مثال: مصنع النور للملابس"></label>
        <label>رقم الهاتف (اختياري)<input data-odebt-new-phone maxlength="40" type="tel"></label>
      </div>
      <div class="form-grid">
        <label>قيمة المديونية (${escapeHtml(currency)})<input data-odebt-amount inputmode="decimal" placeholder="مثال: 15000" required></label>
        <label>ملاحظات (اختياري)<input data-odebt-notes maxlength="500" placeholder="رصيد مرحّل من الدفتر القديم"></label>
      </div>
    `;

    const existingWrap = card.querySelector('[data-odebt-existing]');
    const newWrap = card.querySelector('[data-odebt-new]');
    const existingSel = card.querySelector('[data-odebt-supplier]');
    const newNameInput = card.querySelector('[data-odebt-new-name]');
    const syncRowMode = () => {
      const mode = card.querySelector(`input[name="${rowId}_mode"]:checked`)?.value || defaultMode;
      const isExisting = mode === 'EXISTING';
      if (existingWrap) existingWrap.hidden = !isExisting;
      if (newWrap) newWrap.hidden = isExisting;
      if (existingSel) existingSel.disabled = !isExisting;
      if (newNameInput) newNameInput.required = !isExisting;
    };
    card.querySelectorAll(`input[name="${rowId}_mode"]`).forEach((r) => r.addEventListener('change', syncRowMode));
    card.querySelector('[data-remove-odebt-row]')?.addEventListener('click', () => {
      card.remove();
      syncRowControls();
    });
    syncRowMode();
    rowsWrap?.append(card);
    syncRowControls();
  };

  appendDebtRow();
  root.querySelector('#add-opening-debt-row')?.addEventListener('click', appendDebtRow);

  const idempotencyKey = crypto.randomUUID();
  let isSubmitting = false;
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    const fd = new FormData(event.currentTarget);
    const entryDate = String(fd.get('entryDate') || today);
    const rowEls = [...(rowsWrap?.querySelectorAll('.opening-debt-row') ?? [])];
    const items = [];
    const seenIds = new Set();
    const seenNames = new Set();

    for (let i = 0; i < rowEls.length; i += 1) {
      const rowEl = rowEls[i];
      const mode = rowEl.querySelector('input[type="radio"]:checked')?.value || defaultMode;
      let amountMinor;
      try {
        amountMinor = toMinor(String(rowEl.querySelector('[data-odebt-amount]')?.value ?? '').trim(), decimals);
      } catch (err) {
        toast(`صف ${i + 1}: ${err instanceof Error ? err.message : 'قيمة المديونية غير صالحة'}`, 'error');
        return;
      }
      if (BigInt(amountMinor) <= 0n) {
        toast(`صف ${i + 1}: قيمة المديونية يجب أن تكون أكبر من صفر`, 'error');
        return;
      }
      const notes = String(rowEl.querySelector('[data-odebt-notes]')?.value ?? '').trim() || undefined;
      if (mode === 'EXISTING') {
        const supId = String(rowEl.querySelector('[data-odebt-supplier]')?.value ?? '').trim();
        if (!supId) {
          toast(`صف ${i + 1}: اختر التاجر أولًا`, 'error');
          return;
        }
        if (seenIds.has(supId)) {
          toast(`صف ${i + 1}: لا يمكن تكرار نفس التاجر في أكثر من سطر`, 'error');
          return;
        }
        seenIds.add(supId);
        items.push({ supplierId: supId, amount: amountMinor, notes });
      } else {
        const supName = String(rowEl.querySelector('[data-odebt-new-name]')?.value ?? '').trim();
        if (supName.length < 2) {
          toast(`صف ${i + 1}: اسم التاجر الجديد يجب أن يكون حرفين على الأقل`, 'error');
          return;
        }
        const nameKey = supName.toLowerCase();
        if (seenNames.has(nameKey)) {
          toast(`صف ${i + 1}: اسم التاجر (${supName}) مكرر في القائمة`, 'error');
          return;
        }
        seenNames.add(nameKey);
        const supPhone = String(rowEl.querySelector('[data-odebt-new-phone]')?.value ?? '').trim() || undefined;
        items.push({ newSupplier: { name: supName, phone: supPhone }, amount: amountMinor, notes });
      }
    }

    isSubmitting = true;
    const submitBtn = form.querySelector('[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      await api('/api/suppliers/opening-debt', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey,
          storeId: state.data.selectedStoreId,
          entryDate,
          items,
        }),
      });
      closeModal();
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      render();
      toast('تم تسجيل الديون الافتتاحية للتجار بنجاح');
    } catch (error) {
      isSubmitting = false;
      if (submitBtn) submitBtn.disabled = false;
      toast(error.message, 'error');
    }
  });
}

async function fetchReturnsHistory(offset, append, button = null) {
  const requestKey = currentSalesFilterKey();
  try {
    const searchVal = (state.salesHistorySearch ?? '').trim();
    const queryObj = {
      storeId: state.data.selectedStoreId,
      offset: String(offset),
      limit: '100',
      tzOffset: String(new Date().getTimezoneOffset()),
    };
    if (searchVal) queryObj.search = searchVal;
    if (state.salesFrom && state.salesTo) {
      queryObj.from = state.salesFrom;
      queryObj.to = state.salesTo;
    }
    const params = new URLSearchParams(queryObj);
    const result = await api(`/api/customer-returns?${params.toString()}`);
    state.returnsHistory = append ? [...(state.returnsHistory ?? []), ...result.payload.returns] : result.payload.returns;
    state.returnsHistoryTotal = result.payload.total;
    state.returnsTotalAmount = result.payload.totalRefunds;
    state.returnsHistoryError = null;
    state.returnsKey = requestKey;
    render();
  } catch (error) {
    state.returnsKey = null;
    state.returnsHistory = [];
    state.returnsHistoryTotal = 0;
    state.returnsHistoryError = error?.message || 'تعذر تحميل سجل المرتجعات';
    if (button) button.disabled = false;
    toast(error.message, 'error');
    render();
  }
}

async function bindSalesHistory() {
  ensureSalesDefaultFilter();
  document.querySelector('[data-retry-sales]')?.addEventListener('click', () => {
    state.salesHistoryError = null;
    state.salesSummaryKey = null;
    void fetchSalesHistory(0, false);
  });
  document.querySelector('[data-retry-returns]')?.addEventListener('click', () => {
    state.returnsHistoryError = null;
    state.returnsKey = null;
    void fetchReturnsHistory(0, false);
  });
  const expectedKey = currentSalesFilterKey();
  if ((state.salesSummaryKey !== expectedKey || !state.salesSummary) && !state.salesHistoryError) {
    state.salesSummaryKey = expectedKey;
    void fetchSalesHistory(0, false);
  }
  if (state.returnsKey !== expectedKey && !state.returnsHistoryError) {
    state.returnsKey = expectedKey;
    void fetchReturnsHistory(0, false);
  }

  document.querySelectorAll('[data-sales-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const preset = btn.dataset.salesPreset;
      const range = computeHistoryPresetRange(preset, 'rolling7');
      state.salesPreset = preset;
      state.salesFrom = range.from;
      state.salesTo = range.to;
      state.salesHistory = [];
      state.salesHistoryTotal = 0;
      state.salesHistoryError = null;
      state.salesSummary = null;
      state.salesSummaryKey = currentSalesFilterKey();
      state.returnsHistory = [];
      state.returnsHistoryTotal = 0;
      state.returnsHistoryError = null;
      state.returnsKey = currentSalesFilterKey();
      await Promise.all([fetchSalesHistory(0, false), fetchReturnsHistory(0, false)]);
    });
  });

  const searchForm = document.querySelector('#sales-history-search');
  searchForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const filters = new FormData(searchForm);
    const search = String(filters.get('search') ?? '').trim();
    const from = String(filters.get('from') ?? '').trim();
    const to = String(filters.get('to') ?? '').trim();
    if ((from && !to) || (!from && to)) {
      toast('يجب تحديد تاريخي البداية والنهاية معاً أو تركهما فارغين', 'error');
      return;
    }
    if (from && to && from> to) {
      toast('تاريخ البداية لازم يكون قبل تاريخ النهاية', 'error');
      return;
    }
    state.salesPreset = (!from && !to) ? 'all' : syncPresetWithDates(null, from, to, ['all', 'today', 'week', 'month', 'year'], 'rolling7', 'all');
    state.salesHistorySearch = search;
    state.salesFrom = from;
    state.salesTo = to;
    state.salesHistory = [];
    state.salesHistoryTotal = 0;
    state.salesHistoryError = null;
    state.salesSummary = null;
    state.salesSummaryKey = currentSalesFilterKey();
    state.returnsHistory = [];
    state.returnsHistoryTotal = 0;
    state.returnsHistoryError = null;
    state.returnsKey = currentSalesFilterKey();
    await Promise.all([fetchSalesHistory(0, false), fetchReturnsHistory(0, false)]);
  });

  document.querySelector('#reset-sales-filter')?.addEventListener('click', async () => {
    state.salesPreset = 'all';
    state.salesHistorySearch = '';
    state.salesFrom = '';
    state.salesTo = '';
    state.salesHistory = [];
    state.salesHistoryTotal = 0;
    state.salesHistoryError = null;
    state.salesSummary = null;
    state.salesSummaryKey = currentSalesFilterKey();
    state.returnsHistory = [];
    state.returnsHistoryTotal = 0;
    state.returnsHistoryError = null;
    state.returnsKey = currentSalesFilterKey();
    await Promise.all([fetchSalesHistory(0, false), fetchReturnsHistory(0, false)]);
  });

  document.querySelector('#sales-history-more')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    const currentLength = (state.salesHistory ?? state.data.sales ?? []).length;
    await fetchSalesHistory(currentLength, true, button);
  });

  document.querySelector('#returns-history-more')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    const currentLength = (state.returnsHistory ?? []).length;
    await fetchReturnsHistory(currentLength, true, button);
  });
}

async function fetchSalesHistory(offset, append, button = null) {
  const requestKey = currentSalesFilterKey();
  try {
    const searchVal = (state.salesHistorySearch ?? '').trim();
    const queryObj = {
      storeId: state.data.selectedStoreId,
      offset: String(offset),
      limit: '100',
      tzOffset: String(new Date().getTimezoneOffset()),
    };
    if (searchVal) queryObj.search = searchVal;
    if (state.salesFrom && state.salesTo) {
      queryObj.from = state.salesFrom;
      queryObj.to = state.salesTo;
    }
    const params = new URLSearchParams(queryObj);
    const result = await api(`/api/sales?${params.toString()}`);
    state.salesHistory = append ? [...(state.salesHistory ?? []), ...result.payload.sales] : result.payload.sales;
    state.salesHistoryTotal = result.payload.total;
    state.salesHistoryError = null;
    if (result.payload.summary) {
      state.salesSummary = result.payload.summary;
      state.salesSummaryKey = requestKey;
    }
    render();
  } catch (error) {
    state.salesSummaryKey = null;
    if (!append) {
      state.salesSummary = null;
      state.salesHistory = [];
      state.salesHistoryTotal = 0;
      state.salesHistoryError = error?.message || 'تعذر تحميل سجل المبيعات';
    }
    toast(error.message, 'error');
    if (button) button.disabled = false;
    render();
  }
}

function bindSaleInvoiceButtons() {
  document.querySelectorAll('[data-sale-open]').forEach((button) => button.addEventListener('click', async () => {
    try {
      const result = await api(`/api/sales/${encodeURIComponent(button.dataset.saleOpen)}`);
      showSaleDetails(result.payload);
    } catch (error) { toast(error.message, 'error'); }
  }));
}

function showSaleDetails(sale) {
  const root = getModalRoot();
  const totalReturned = (sale.returns ?? []).reduce((sum, item) => sum + BigInt(typeof item.refundAmount === 'object' ? item.refundAmount.amount : item.refundAmount || '0'), 0n).toString();
  const hasDiscount = sale.discountTotal && BigInt(sale.discountTotal.amount)> 0n;
  const hasChange = sale.changeGiven && BigInt(sale.changeGiven.amount)> 0n;
  const canReturn = (state.data.capabilities.canRefund || state.data.capabilities.canReturnSale) && (sale.items ?? []).some((item) => BigInt(item.returnableQuantity ?? item.quantity ?? '0')> 0n);

  root.innerHTML = `
    <div class="modal-backdrop">
      <section class="modal-card invoice-detail-card" role="dialog" aria-modal="true" aria-labelledby="sale-details-title">
        <div class="modal-heading">
          <div style="display:flex;align-items:center;gap:var(--sp-12);">
            <div>
              <span class="eyebrow eyebrow-dark">فاتورة مبيعات المتجر</span>
              <div style="display:flex;align-items:center;gap:var(--sp-8);margin-top:var(--sp-2);">
                <h2 id="sale-details-title" style="margin:0;font-size:var(--fs-16);font-weight:var(--fw-semibold);">فاتورة مبيعات</h2>
                <span class="invoice-number-chip">#${escapeHtml(sale.saleNumber)}</span>
              </div>
            </div>
          </div>
          <button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button>
        </div>

        <div class="modal-body invoice-modal-body">
          <div class="invoice-meta-badges">
            <div class="invoice-meta-badge">
              <small>تاريخ وتوقيت الفاتورة</small>
              <strong>${formatDateTimeInTz(sale.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</strong>
            </div>
            <div class="invoice-meta-badge">
              <small>الكاشير المسؤول</small>
              <strong>${escapeHtml(sale.cashierName)}</strong>
            </div>
            <div class="invoice-meta-badge">
              <small>العميل</small>
              <strong>${escapeHtml(sale.customerName || 'عميل نقدي')}</strong>
            </div>
          </div>

          <div class="invoice-table-container">
            <div class="table-scroll" style="margin:0;">
              <table class="invoice-table">
                <thead>
                  <tr>
                    <th>الصنف / الموديل</th>
                    <th>كود القطعة</th>
                    <th style="text-align:center;">الكمية</th>
                    <th>سعر الوحدة</th>
                    ${hasDiscount ? '<th>الخصم</th>' : ''}
                    <th>الإجمالي</th>
                  </tr>
                </thead>
                <tbody>
                  ${sale.items.map((item) => `
                    <tr>
                      <td><strong>${escapeHtml(item.name)}</strong></td>
                      <td><span class="sku-code">${escapeHtml(item.sku)}</span></td>
                      <td style="text-align:center;"><strong>${item.quantity}</strong></td>
                      <td>${money(item.unitPrice)}</td>
                      ${hasDiscount ? `<td>${money({ ...item.netRevenue, amount: (BigInt(item.lineDiscount?.amount ?? '0') + BigInt(item.cartDiscountShare?.amount ?? '0')).toString() })}</td>` : ''}
                      <td class="table-total">${money(item.netRevenue)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="invoice-clean-summary">
            ${hasDiscount ? `
              <div class="summary-line">
                <span>الإجمالي قبل الخصم:</span>
                <span>${money(sale.subtotal)}</span>
              </div>
              <div class="summary-line" style="color:var(--danger-ink);">
                <span>قيمة الخصم:</span>
                <strong>- ${money(sale.discountTotal)}</strong>
              </div>
            ` : ''}
            <div class="summary-line main-total">
              <span>إجمالي الفاتورة الأساسي:</span>
              <strong class="grand-amount">${money(sale.total)}</strong>
            </div>
            ${BigInt(totalReturned)> 0n ? `
              <div class="summary-line" style="color:var(--danger-ink);">
                <span>إجمالي المرتجعات المخصومة:</span>
                <strong>- ${money({ ...sale.total, amount: totalReturned })}</strong>
              </div>
              <div class="summary-line main-total" style="border-top:1px dashed var(--line);padding-top:var(--sp-8);">
                <span>صافي الفاتورة بعد المرتجع:</span>
                <strong class="grand-amount" style="color:var(--success-ink);">${money(sale.netTotal ?? { ...sale.total, amount: (BigInt(sale.total.amount) - BigInt(totalReturned)).toString() })}</strong>
              </div>
            ` : ''}
            ${sale.cogs && sale.grossProfit ? `
              <div class="summary-line" style="font-size:var(--fs-13);color:var(--muted);">
                <span>${BigInt(totalReturned) > 0n ? 'صافي تكلفة البضاعة (بعد المرتجع):' : 'صافي تكلفة البضاعة:'} <strong>${money(sale.cogs)}</strong></span>
                <span>المكسب المحقق: <strong style="color:${BigInt(sale.grossProfit.amount)>= 0n ? 'var(--success-ink)' : 'var(--danger-ink)'};">${money(sale.grossProfit)}</strong></span>
              </div>
            ` : ''}
            <div class="summary-line">
              <span>طريقة السداد:</span>
              <span class="payment-badge">${sale.payments.map((p) => `${methodLabel(p.method)}: ${money(p.amount)}`).join(' · ')}</span>
            </div>
            ${hasChange ? `
              <div class="summary-line change-line">
                <span>المتبقي للعميل (الباقي):</span>
                <strong>${money(sale.changeGiven)}</strong>
              </div>
            ` : ''}
          </div>

          ${sale.returns.length ? `
            <div class="invoice-returns-box" style="padding:var(--sp-12) var(--sp-16);background:var(--danger-tint);border:1px solid var(--danger);border-radius:var(--r-card);">
              <strong style="color:var(--danger-ink);font-size:var(--fs-13);display:block;margin-bottom:var(--sp-8);">المرتجعات المسجلة:</strong>
              <div style="display:flex;flex-direction:column;gap:var(--sp-4);">
                ${sale.returns.map((item) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;font-size:var(--fs-13);padding:var(--sp-4) 0;">
                    <span>${escapeHtml(item.returnNumber)} · ${methodLabel(item.paymentMethod)}</span>
                    <strong>${money(item.refundAmount)}</strong>
                  </div>
                `).join('')}
              </div>
              <div style="border-top:1px dashed var(--danger);margin-top:var(--sp-8);padding-top:var(--sp-8);display:flex;justify-content:space-between;font-weight:var(--fw-semibold);font-size:var(--fs-13);">
                <span>إجمالي المرتجع:</span>
                <strong style="color:var(--danger-ink);">${money({ ...sale.total, amount: totalReturned })}</strong>
              </div>
            </div>
          ` : ''}
        </div>

        <div class="modal-actions" style="display:flex;justify-content:space-between;align-items:center;">
          <button class="button button-secondary" data-close-modal>إغلاق</button>
          <div style="display:flex;align-items:center;gap:var(--sp-8);">
            ${canReturn ? '<button class="button button-secondary" type="button" id="invoice-start-exchange-btn" style="color:var(--purple);border-color:var(--purple);font-weight:var(--fw-semibold);">استبدال صنف / مقاس</button>' : ''}
            ${canReturn ? '<button class="button button-secondary" type="button" id="invoice-start-return-btn" style="color:var(--danger-ink);border-color:var(--danger-ink);font-weight:var(--fw-semibold);">عمل مرتجع من هذه الفاتورة</button>' : ''}
            <button class="button button-primary" type="button" data-print-invoice>طباعة الفاتورة</button>
          </div>
        </div>
      </section>
    </div>
  `;
  root.querySelectorAll('[data-close-modal]').forEach((button) => button.addEventListener('click', () => { root.innerHTML = ''; }));
  root.querySelector('[data-print-invoice]')?.addEventListener('click', () => void showThermalReceiptModal(sale.id));
  root.querySelector('#invoice-start-exchange-btn')?.addEventListener('click', () => {
    void showSaleExchangeModal(sale);
  });
  root.querySelector('#invoice-start-return-btn')?.addEventListener('click', () => {
    openSaleReturnModal(sale);
  });
}

async function showSaleExchangeModal(saleOrId) {
  if (!state.data?.activeShift) {
    toast('يجب بدء الشيفت أولاً قبل إجراء الاستبدال', 'error');
    showStartShiftModal();
    return;
  }
  let sale = typeof saleOrId === 'object' && saleOrId ? saleOrId : null;
  const saleId = typeof saleOrId === 'string' ? saleOrId : sale?.id;
  if (!sale || !sale.items || !sale.items[0] || sale.items[0].returnableQuantity === undefined) {
    try {
      const res = await api(`/api/sales/${encodeURIComponent(saleId)}`);
      sale = res.payload;
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
  }

  const returnableItems = (sale.items ?? []).filter((item) => BigInt(item.returnableQuantity ?? '0')> 0n);
  if (!returnableItems.length) {
    toast('جميع أصناف هذه الفاتورة تم إرجاعها أو استبدالها بالفعل', 'error');
    return;
  }

  const replacementChoices = [];
  for (const prod of state.data.products ?? []) {
    if (!prod.isActive) continue;
    for (const v of prod.variants ?? []) {
      if (!v.isActive) continue;
      const priceMinor = BigInt(v.retailPrice?.amount ?? v.price?.amount ?? '0');
      const avail = BigInt(v.quantity ?? '0');
      if (priceMinor <= 0n) continue;
      if (prod.itemKind === 'PRODUCT' && avail <= 0n) continue;
      const attrLabel = formatVariantAttributes(prod, v.attributes, '');
      replacementChoices.push({
        variantId: v.id,
        label: `${prod.name}${attrLabel ? ` (${attrLabel})` : ''} · ${v.sku}`,
        priceMinor,
        available: avail,
        stockTracked: prod.itemKind === 'PRODUCT',
      });
    }
  }
  if (!replacementChoices.length) {
    toast('لا توجد أصناف بديلة متاحة بالمخزون وسعر البيع حالياً', 'error');
    return;
  }

  const root = getModalRoot();
  const currency = sale.total?.currency || state.data.company.currency;
  const decimals = sale.total?.decimals ?? currencyDecimals(currency);
  const fmt = (minor) => money({ amount: minor.toString(), currency, decimals });

  root.innerHTML = `
    <div class="modal-backdrop">
      <section class="modal-card invoice-detail-card" role="dialog" aria-modal="true" aria-labelledby="exchange-modal-title">
        <div class="modal-heading" style="padding:var(--sp-16) var(--sp-24); border-bottom:1px solid var(--line);">
          <div>
            <span class="eyebrow eyebrow-dark">استبدال صنف / مقاس مع حفظ تاريخ الشيفتات السابقة</span>
            <div style="display:flex;align-items:center;gap:var(--sp-8);margin-top:var(--sp-2);">
              <h2 id="exchange-modal-title" style="margin:0;font-size:var(--fs-16);font-weight:var(--fw-semibold);">استبدال صنف من فاتورة</h2>
              <span class="invoice-number-chip">#${escapeHtml(sale.saleNumber)}</span>
            </div>
          </div>
          <button type="button" class="modal-close" data-close-exchange aria-label="إغلاق">×</button>
        </div>

        <form id="sale-exchange-form" class="modal-form" style="padding:var(--sp-20) var(--sp-24); display:flex; flex-direction:column; gap:var(--sp-12);">
          <div class="form-grid">
            <label>الصنف المرجع من الفاتورة
              <select name="originalSaleItemId" id="ex-old-item">
                ${returnableItems.map((it) => `<option value="${it.id}">${escapeHtml(it.name)} (متاح: ${it.returnableQuantity})</option>`).join('')}
              </select>
            </label>
            <label>كمية الاسترجاع
              <input type="number" name="returnQuantity" id="ex-old-qty" min="1" max="${returnableItems[0].returnableQuantity}" step="1" value="1" required>
            </label>
          </div>

          <div class="form-grid">
            <label>الصنف / المقاس / اللون البديل
              <select name="replacementVariantId" id="ex-new-variant">
                ${replacementChoices.map((c) => `<option value="${c.variantId}">${escapeHtml(c.label)} — ${escapeHtml(fmt(c.priceMinor))} (${c.stockTracked ? `متاح ${c.available}` : 'خدمة'})</option>`).join('')}
              </select>
            </label>
            <label>الكمية البديلة
              <input type="number" name="replacementQuantity" id="ex-new-qty" min="1" max="${replacementChoices[0].stockTracked ? replacementChoices[0].available.toString() : '999'}" step="1" value="1" required>
            </label>
          </div>

          <div class="invoice-clean-summary" style="margin:0; padding:var(--sp-16) var(--sp-20); border-radius:var(--r-card);">
            <div class="summary-line"><span>قيمة الرصيد المرجع (صافي الفاتورة):</span><strong id="ex-old-credit">0.00 ${currency}</strong></div>
            <div class="summary-line"><span>سعر الصنف البديل:</span><strong id="ex-new-total">0.00 ${currency}</strong></div>
            <div class="summary-line main-total"><span>فرق السعر في الدرج:</span><strong id="ex-diff-label">0.00 ${currency}</strong></div>
          </div>

          <div class="form-grid">
            <label>طريقة تسوية الفرق بالشيفت الحالي
              <select name="paymentMethod">
                <option value="CASH">نقدي (الدرج النقدي)</option>
                <option value="CARD">بطاقة</option>
                <option value="MOBILE">محفظة إلكترونية</option>
              </select>
            </label>
            <label>ملاحظات (اختياري)
              <input name="notes" maxlength="300" placeholder="تبديل مقاس أو لون">
            </label>
          </div>

          <div id="ex-error-box" role="alert" style="display:none;padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);background:var(--danger-tint);color:var(--danger-ink);font-weight:var(--fw-semibold);font-size:var(--fs-13);"></div>

          <div class="modal-actions" style="margin:0; padding:var(--sp-16) 0 0; border-top:1px solid var(--line); display:flex; justify-content:space-between; align-items:center;">
            <button type="button" class="button button-secondary" data-close-exchange>إلغاء</button>
            <button type="submit" class="button button-primary" id="confirm-exchange-btn">تأكيد الاستبدال</button>
          </div>
        </form>
      </section>
    </div>
  `;

  const close = () => { root.innerHTML = ''; };
  root.querySelectorAll('[data-close-exchange]').forEach((b) => b.addEventListener('click', close));

  const form = root.querySelector('#sale-exchange-form');
  const oldSel = form.querySelector('#ex-old-item');
  const oldQtyEl = form.querySelector('#ex-old-qty');
  const newSel = form.querySelector('#ex-new-variant');
  const newQtyEl = form.querySelector('#ex-new-qty');
  const oldCreditEl = form.querySelector('#ex-old-credit');
  const newTotalEl = form.querySelector('#ex-new-total');
  const diffLabelEl = form.querySelector('#ex-diff-label');
  const errBox = form.querySelector('#ex-error-box');
  const confirmBtn = form.querySelector('#confirm-exchange-btn');

  const itemRefundFor = (item, qtyBig) => {
    const soldQty = BigInt(item.quantity ?? '0');
    const remQty = BigInt(item.returnableQuantity ?? '0');
    const origNet = BigInt(item.netRevenue?.amount ?? (BigInt(item.unitPrice.amount) * soldQty).toString());
    const netAfter = BigInt(item.netRevenueAfterReturn?.amount ?? origNet.toString());
    const alreadyRef = origNet - netAfter;
    if (qtyBig <= 0n || qtyBig> remQty) return 0n;
    return qtyBig === remQty ? (origNet - alreadyRef) : ((origNet * qtyBig) / soldQty);
  };

  const syncExchange = () => {
    const oldItem = returnableItems.find((i) => i.id === oldSel.value) ?? returnableItems[0];
    const newChoice = replacementChoices.find((c) => c.variantId === newSel.value) ?? replacementChoices[0];
    if (oldItem) oldQtyEl.max = oldItem.returnableQuantity;
    if (newChoice && newChoice.stockTracked) newQtyEl.max = newChoice.available.toString();

    const oldStr = String(oldQtyEl.value ?? '').trim();
    const newStr = String(newQtyEl.value ?? '').trim();
    let errMsg = '';
    if (!/^[1-9]\d{0,5}$/.test(oldStr) || BigInt(oldStr)> BigInt(oldItem.returnableQuantity)) {
      errMsg = 'كمية الاسترجاع غير صالحة';
    } else if (!/^[1-9]\d{0,5}$/.test(newStr) || (newChoice.stockTracked && BigInt(newStr)> newChoice.available)) {
      errMsg = 'الكمية البديلة غير صالحة أو تتجاوز المتاح في المخزون';
    }

    if (errMsg) {
      errBox.textContent = errMsg;
      errBox.style.display = 'block';
      confirmBtn.disabled = true;
      return;
    }
    errBox.style.display = 'none';
    confirmBtn.disabled = false;

    const oldCredit = itemRefundFor(oldItem, BigInt(oldStr));
    const newTotal = newChoice.priceMinor * BigInt(newStr);
    const diff = newTotal - oldCredit;
    oldCreditEl.textContent = fmt(oldCredit);
    newTotalEl.textContent = fmt(newTotal);
    if (diff> 0n) {
      diffLabelEl.textContent = `يدفع العميل فرق: +${fmt(diff)}`;
      diffLabelEl.style.color = 'var(--success-ink)';
    } else if (diff < 0n) {
      diffLabelEl.textContent = `يُرد للعميل فرق: -${fmt(-diff)}`;
      diffLabelEl.style.color = 'var(--danger-ink)';
    } else {
      diffLabelEl.textContent = `استبدال متكافئ (0.00 ${currency})`;
      diffLabelEl.style.color = 'var(--ink)';
    }
  };

  oldSel.addEventListener('change', syncExchange);
  oldQtyEl.addEventListener('input', syncExchange);
  newSel.addEventListener('change', syncExchange);
  newQtyEl.addEventListener('input', syncExchange);
  syncExchange();

  let isSubmitting = false;
  const exchangeIdempotencyKey = crypto.randomUUID();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    isSubmitting = true;
    confirmBtn.disabled = true;
    try {
      const fd = new FormData(form);
      const res = await api(`/api/sales/${encodeURIComponent(sale.id)}/exchange`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: exchangeIdempotencyKey,
          storeId: state.data.selectedStoreId,
          paymentMethod: String(fd.get('paymentMethod') || 'CASH'),
          returnedItems: [{ originalSaleItemId: String(fd.get('originalSaleItemId')), quantity: String(fd.get('returnQuantity')).trim() }],
          replacementItems: [{ variantId: String(fd.get('replacementVariantId')), quantity: String(fd.get('replacementQuantity')).trim() }],
          notes: String(fd.get('notes') || '').trim() || undefined,
        }),
      });
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      close();
      render();
      toast(`تم الاستبدال بنجاح: مرتجع ${res.returnNumber} وفاتورة بديلة ${res.saleNumber}`);
    } catch (err) {
      isSubmitting = false;
      confirmBtn.disabled = false;
      toast(err.message, 'error');
    }
  });
}

async function openSaleReturnModal(saleOrId) {
  let sale = typeof saleOrId === 'object' && saleOrId ? saleOrId : null;
  const saleId = typeof saleOrId === 'string' ? saleOrId : sale?.id;
  if (!sale || !sale.items || !sale.items[0] || sale.items[0].returnableQuantity === undefined) {
    try {
      const res = await api(`/api/sales/${encodeURIComponent(saleId)}`);
      sale = res.payload;
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
  }

  const returnableItems = (sale.items ?? []).filter((item) => BigInt(item.returnableQuantity ?? '0')> 0n);
  if (!returnableItems.length) {
    toast('جميع أصناف هذه الفاتورة تم إرجاعها بالفعل', 'error');
    return;
  }

  const root = getModalRoot();
  const currency = sale.total?.currency || state.data.company.currency;
  const decimals = sale.total?.decimals ?? currencyDecimals(currency);

  root.innerHTML = `
    <div class="modal-backdrop">
      <section class="modal-card invoice-detail-card" role="dialog" aria-modal="true" aria-labelledby="return-modal-title">
        <div class="modal-heading" style="padding:var(--sp-16) var(--sp-24); border-bottom:1px solid var(--line);">
          <div>
            <span class="eyebrow eyebrow-dark">إرجاع مبيعات · إرجاع قطعة معينة أو الفاتورة</span>
            <div style="display:flex;align-items:center;gap:var(--sp-8);margin-top:var(--sp-2);">
              <h2 id="return-modal-title" style="margin:0;font-size:var(--fs-16);font-weight:var(--fw-semibold);">تسجيل مرتجع من فاتورة</h2>
              <span class="invoice-number-chip">#${escapeHtml(sale.saleNumber)}</span>
            </div>
            <p style="margin-top:var(--sp-4);">حدد عدد القطع المراد إرجاعها لكل صنف (يمكن إرجاع قطعة واحدة فقط) مع طريقة رد المبلغ.</p>
          </div>
          <button type="button" class="modal-close" data-close-return aria-label="إغلاق">×</button>
        </div>

        <form id="sale-return-form" class="modal-form" style="padding:var(--sp-20) var(--sp-24); display:flex; flex-direction:column; gap:var(--sp-16);">
          <div class="invoice-table-container">
            <div class="table-scroll" style="margin:0;">
              <table class="invoice-table" style="margin:0; width:100%;">
                <thead>
                  <tr>
                    <th>الصنف / الموديل</th>
                    <th>الكمية المشتراة</th>
                    <th>المتاح للإرجاع</th>
                    <th>سعر القطعة</th>
                    <th style="min-width:140px;text-align:center;">الكمية المراد إرجاعها</th>
                    <th>المبلغ المسترد</th>
                  </tr>
                </thead>
                <tbody>
                  ${returnableItems.map((item) => `
                    <tr>
                      <td>
                        <strong>${escapeHtml(item.name)}</strong>
                        <div style="font-size:var(--fs-12);color:var(--muted);">${escapeHtml(item.sku)}</div>
                      </td>
                      <td>${item.quantity} قطعة</td>
                      <td><strong style="color:var(--brand);">${item.returnableQuantity} قطعة</strong></td>
                      <td>${money(item.unitPrice)}</td>
                      <td style="text-align:center;">
                        <div class="quantity-control" style="display:inline-flex;margin:auto;">
                          <button type="button" data-return-step="-1" data-item-id="${item.id}">−</button>
                          <input type="number" name="qty:${item.id}" data-item-id="${item.id}" min="0" max="${item.returnableQuantity}" step="1" value="0" style="width:50px;height:26px;text-align:center;font-weight:var(--fw-semibold);border:0;background:transparent;">
                          <button type="button" data-return-step="1" data-item-id="${item.id}">+</button>
                        </div>
                      </td>
                      <td class="table-total" data-item-refund="${item.id}">0 ${currency}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="invoice-clean-summary" style="margin:0; padding:var(--sp-16) var(--sp-20); border-radius:var(--r-card);">
            <div class="summary-line">
              <span>إجمالي القطع المحددة للإرجاع:</span>
              <strong id="return-total-pieces" style="font-size:var(--fs-14);color:var(--danger-ink);">0 قطعة</strong>
            </div>
            <div class="summary-line main-total">
              <span>إجمالي المبلغ المسترد للعميل:</span>
              <strong class="grand-amount" id="return-total-amount" style="color:var(--danger-ink);">0 ${currency}</strong>
            </div>
            <div class="form-grid" style="margin-top:var(--sp-12);">
              <label>
                <span>طريقة رد المبلغ للعميل</span>
                <select name="paymentMethod" required style="height:40px;">
                  <option value="CASH">نقدي (من الدرج النقدي)</option>
                  <option value="CARD">بطاقة</option>
                  <option value="MOBILE">محفظة إلكترونية</option>
                  <option value="OTHER">أخرى</option>
                </select>
              </label>
              <label>
                <span>سبب الإرجاع / ملاحظات (اختياري)</span>
                <input name="notes" placeholder="مقاس غير مناسب، استبدال، إلخ" style="height:40px;">
              </label>
            </div>
          </div>

          <div class="modal-actions" style="margin:0; padding:var(--sp-16) var(--sp-24); border-top:1px solid var(--line); display:flex; justify-content:space-between; align-items:center;">
            <button type="button" class="button button-secondary" data-close-return>إلغاء</button>
            <button type="submit" class="button button-primary" id="confirm-sale-return-btn" disabled style="background:var(--danger-ink);border-color:var(--danger-ink);">
              تأكيد إرجاع القطع ورد المبلغ
            </button>
          </div>
        </form>
      </section>
    </div>
  `;

  const close = () => { root.innerHTML = ''; };
  root.querySelectorAll('[data-close-return]').forEach((b) => b.addEventListener('click', close));

  const form = root.querySelector('#sale-return-form');
  const confirmBtn = root.querySelector('#confirm-sale-return-btn');
  const totalPiecesEl = root.querySelector('#return-total-pieces');
  const totalAmountEl = root.querySelector('#return-total-amount');

  const calcItemReturnMinor = (item, qtyBig) => {
    if (qtyBig <= 0n) return 0n;
    const soldQty = BigInt(item.quantity ?? '0');
    const remQty = BigInt(item.returnableQuantity ?? '0');
    const origNet = BigInt(item.netRevenue?.amount ?? (BigInt(item.unitPrice.amount) * soldQty).toString());
    const netAfter = BigInt(item.netRevenueAfterReturn?.amount ?? origNet.toString());
    const alreadyRefunded = origNet - netAfter;
    return qtyBig === remQty ? (origNet - alreadyRefunded) : ((origNet * qtyBig) / soldQty);
  };

  let dirtyErrorEl = root.querySelector('#return-dirty-error');
  if (!dirtyErrorEl) {
    dirtyErrorEl = document.createElement('div');
    dirtyErrorEl.id = 'return-dirty-error';
    dirtyErrorEl.setAttribute('role', 'alert');
    dirtyErrorEl.style.cssText = 'display:none;padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);background:var(--danger-tint);color:var(--danger-ink);font-weight:var(--fw-semibold);font-size:var(--fs-13);';
    confirmBtn?.parentElement?.before(dirtyErrorEl);
  }

  const updateCalculations = () => {
    let totalPieces = 0n;
    let totalMinor = 0n;
    let dirtyErr = '';
    returnableItems.forEach((item) => {
      const input = form.querySelector(`input[name="qty:${item.id}"]`);
      const raw = String(input.value ?? '').trim();
      const lineRefundEl = root.querySelector(`[data-item-refund="${item.id}"]`);
      if (raw === '' || raw === '0') {
        if (lineRefundEl) lineRefundEl.textContent = money({ amount: '0', currency, decimals });
        return;
      }
      if (/^\d{12,14}$/.test(raw)) {
        dirtyErr = 'تم مسح باركود بالخطأ داخل خانة كمية المرتجع';
        if (lineRefundEl) lineRefundEl.textContent = '—';
        return;
      }
      if (!/^\d{1,6}$/.test(raw)) {
        dirtyErr = `الكمية المدخلة للصنف "${item.name}" غير صالحة (أدخل رقماً صحيحاً فقط بدون كسور أو رموز)`;
        if (lineRefundEl) lineRefundEl.textContent = '—';
        return;
      }
      const valBig = BigInt(raw);
      if (valBig> BigInt(item.returnableQuantity)) {
        dirtyErr = `الكمية المطلوب إرجاعها من "${item.name}" تتجاوز المتاح (${item.returnableQuantity})`;
        if (lineRefundEl) lineRefundEl.textContent = '—';
        return;
      }
      const lineMinor = calcItemReturnMinor(item, valBig);
      totalPieces += valBig;
      totalMinor += lineMinor;
      if (lineRefundEl) lineRefundEl.textContent = money({ amount: lineMinor.toString(), currency, decimals });
    });

    dirtyErrorEl.textContent = dirtyErr;
    dirtyErrorEl.style.display = dirtyErr ? 'block' : 'none';
    totalPiecesEl.textContent = `${totalPieces} قطعة`;
    totalAmountEl.textContent = money({ amount: totalMinor.toString(), currency, decimals });
    confirmBtn.disabled = Boolean(dirtyErr) || totalPieces <= 0n;
    confirmBtn.textContent = dirtyErr
      ? 'تحقق من الكمية المدخلة'
      : totalPieces> 0n
        ? `↩️ تأكيد إرجاع (${totalPieces} قطعة) بمبلغ ${money({ amount: totalMinor.toString(), currency, decimals })}`
        : 'حدد قطعة واحدة على الأقل للإرجاع';
  };

  root.querySelectorAll('[data-return-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = form.querySelector(`input[name="qty:${btn.dataset.itemId}"]`);
      const step = Number(btn.dataset.returnStep);
      input.value = Math.max(0, Math.min(Number(input.max), (Number(input.value) || 0) + step));
      updateCalculations();
    });
  });

  form.querySelectorAll('input[type="number"]').forEach((input) => {
    input.addEventListener('input', updateCalculations);
  });

  let returnSubmitting = false;
  const returnIdempotencyKey = crypto.randomUUID();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (returnSubmitting) return;
    updateCalculations();
    if (confirmBtn.disabled) return;
    returnSubmitting = true;
    confirmBtn.disabled = true;
    try {
      const items = returnableItems
        .map((item) => ({
          originalSaleItemId: item.id,
          quantity: String(form.querySelector(`input[name="qty:${item.id}"]`).value ?? '').trim() || '0',
        }))
        .filter((item) => /^\d+$/.test(item.quantity) && BigInt(item.quantity)> 0n);

      if (!items.length) throw new Error('حدد صنفًا واحدًا على الأقل للمرتجع');

      const body = {
        idempotencyKey: returnIdempotencyKey,
        storeId: state.data.selectedStoreId,
        paymentMethod: form.elements.namedItem('paymentMethod').value,
        items,
      };

      await api(`/api/sales/${encodeURIComponent(sale.id)}/returns`, {
        method: 'POST',
        body: JSON.stringify(body),
      });

      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      close();
      render();
      toast('تم تسجيل المرتجع بنجاح وتحديث أرصدة المخزون وكافة الحسابات');
    } catch (err) {
      returnSubmitting = false;
      toast(err.message, 'error');
      confirmBtn.disabled = false;
    }
  });
}

function bindReturns() {
  document.querySelectorAll('.start-return').forEach((button) => button.addEventListener('click', () => {
    openSaleReturnModal(button.dataset.sale);
  }));
}

function bindMonthlyExpenses() {
  // Month archive navigation
  document.querySelector('#btn-prev-month')?.addEventListener('click', async (e) => {
    const y = Number(e.currentTarget.dataset.year);
    const m = Number(e.currentTarget.dataset.month);
    state.selectedExpenseYear = y;
    state.selectedExpenseMonth = m;
    await loadData(state.data.selectedStoreId, y, m);
    render();
  });

  document.querySelector('#btn-next-month')?.addEventListener('click', async (e) => {
    const y = Number(e.currentTarget.dataset.year);
    const m = Number(e.currentTarget.dataset.month);
    state.selectedExpenseYear = y;
    state.selectedExpenseMonth = m;
    await loadData(state.data.selectedStoreId, y, m);
    render();
  });

  document.querySelector('#btn-current-month')?.addEventListener('click', async (e) => {
    const y = Number(e.currentTarget.dataset.year);
    const m = Number(e.currentTarget.dataset.month);
    state.selectedExpenseYear = y;
    state.selectedExpenseMonth = m;
    await loadData(state.data.selectedStoreId, y, m);
    render();
  });

  document.querySelector('#expense-month-picker')?.addEventListener('change', async (e) => {
    const [y, m] = e.currentTarget.value.split('-').map(Number);
    state.selectedExpenseYear = y;
    state.selectedExpenseMonth = m;
    await loadData(state.data.selectedStoreId, y, m);
    render();
  });

  // Add obligation (supports setting initialAmount for current month in 1 step)
  document.querySelector('#new-monthly-obligation')?.addEventListener('click', () => {
    const decimals = currencyDecimals(state.data.company.currency);
    supplierModal(`
      <label style="font-weight:var(--fw-semibold);">اسم الالتزام
        <input name="name" required minlength="2" maxlength="120" placeholder="مثال: إيجار المحل" autofocus>
      </label>
      <label style="font-weight:var(--fw-semibold);margin-top:var(--sp-8);">التصنيف
        <select name="categoryCode">
          <option value="RENT">إيجار</option>
          <option value="UTILITIES">مرافق وفواتير</option>
          <option value="TRANSPORT">نقل ومواصلات</option>
          <option value="MAINTENANCE">صيانة</option>
          <option value="SUPPLIES">مستلزمات تشغيل</option>
          <option value="OTHER">أخرى</option>
        </select>
      </label>
      <div class="form-grid" style="margin-top:var(--sp-8);">
        <label style="font-weight:var(--fw-semibold);">مبلغ الشهر (${state.data.company.currency})
          <input name="initialAmount" inputmode="decimal" placeholder="مثال: 4000">
        </label>
        <label style="font-weight:var(--fw-semibold);">يوم الاستحقاق في الشهر
          <input name="dueDay" type="number" min="1" max="31" value="1" required>
        </label>
      </div>
      <input type="hidden" name="storeId" value="${state.data.selectedStoreId}">
      <input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">
    `,
    'monthly-obligation-form',
    '/api/recurring-expenses',
    (data) => ({
      storeId: data.storeId,
      categoryCode: data.categoryCode,
      name: data.name,
      dueDay: Number.parseInt(String(data.dueDay), 10),
      initialAmount: data.initialAmount ? toMinor(data.initialAmount, decimals) : undefined,
      idempotencyKey: data.idempotencyKey
    }),
    'تم إضافة الالتزام وتثبيت مبلغه بنجاح');
  });

  document.querySelector('[data-retry-expenses]')?.addEventListener('click', () => {
    state.monthlyDirectExpensesError = null;
    state.monthlyDirectExpensesKey = null;
    render();
  });

  document.querySelectorAll('.edit-obligation-btn').forEach((button) => button.addEventListener('click', (event) => {
    event.stopPropagation();
    const obligationId = button.dataset.obligation;
    const obligationsList = Array.isArray(state.data.monthlyExpenses) ? state.data.monthlyExpenses : (state.data.monthlyExpenses?.items ?? []);
    const item = obligationsList.find((entry) => entry.id === obligationId);
    if (!item) return;
    const categoryCodeByName = {
      'إيجار المحل': 'RENT',
      'مرافق وفواتير': 'UTILITIES',
      'نقل ومواصلات': 'TRANSPORT',
      'صيانة': 'MAINTENANCE',
      'مستلزمات تشغيل': 'SUPPLIES',
      'التزامات أخرى': 'OTHER',
    };
    const currentCode = categoryCodeByName[item.category] || 'OTHER';
    const optionsMarkup = [
      ['RENT', 'إيجار'],
      ['UTILITIES', 'مرافق وفواتير'],
      ['TRANSPORT', 'نقل ومواصلات'],
      ['MAINTENANCE', 'صيانة'],
      ['SUPPLIES', 'مستلزمات تشغيل'],
      ['OTHER', 'أخرى'],
    ].map(([code, label]) => `<option value="${code}" ${code === currentCode ? 'selected' : ''}>${label}</option>`).join('');
    supplierModal(`
      <label>اسم الالتزام
        <input name="name" required minlength="2" maxlength="120" value="${escapeHtml(item.name)}" autofocus>
      </label>
      <label>التصنيف
        <select name="categoryCode">${optionsMarkup}</select>
      </label>
      <label>يوم الاستحقاق في الشهر
        <input name="dueDay" type="number" min="1" max="31" value="${escapeHtml(String(item.dueDay ?? 1))}" required>
      </label>
    `,
    'edit-obligation-form',
    `/api/recurring-expenses/${encodeURIComponent(obligationId)}`,
    (data) => ({
      name: String(data.name ?? '').trim(),
      categoryCode: data.categoryCode,
      dueDay: Number.parseInt(String(data.dueDay), 10),
    }),
    'تم تعديل بيانات الالتزام الشهري بنجاح',
    'PATCH');
  }));

  // Confirm monthly amount
  document.querySelectorAll('.confirm-monthly').forEach((button) => button.addEventListener('click', (event) => {
    event.stopPropagation();
    const period = state.data.monthlyPeriod;
    const decimals = currencyDecimals(state.data.company.currency);
    const name = button.dataset.name || 'الالتزام';
    const suggested = button.dataset.suggested || '';

    supplierModal(`
      <div style="font-size:var(--fs-14);font-weight:var(--fw-semibold);color:var(--ink);margin-bottom:var(--sp-12);">تحديد قيمة ${escapeHtml(name)} لشهر <strong>${period.month} / ${period.year}</strong></div>
      <label style="font-weight:var(--fw-semibold);font-size:var(--fs-13);color:var(--ink);">إجمالي المبلغ للشهر (${state.data.company.currency}):
        <input name="amount" inputmode="decimal" value="${suggested}" placeholder="مثال: 4000" required autofocus style="font-weight:var(--fw-semibold);font-size:var(--fs-16);height:44px;color:var(--purple);padding:0 var(--sp-12);margin-top:var(--sp-4);">
      </label>
      <input type="hidden" name="year" value="${period.year}">
      <input type="hidden" name="month" value="${period.month}">
    `,
    'monthly-actual-form',
    `/api/recurring-expenses/${button.dataset.obligation}/actual`,
    (data) => ({ year: Number(data.year), month: Number(data.month), amount: toMinor(data.amount, decimals) }),
    'تم تحديد وتأكيد قيمة الشهر بنجاح');
  }));

  // Pay monthly (clean, minimal modal with daily share pre-filled)
  document.querySelectorAll('.pay-monthly').forEach((button) => button.addEventListener('click', (event) => {
    event.stopPropagation();
    const decimals = currencyDecimals(state.data.company.currency);
    const digits = BigInt(button.dataset.remaining).toString().padStart(decimals + 1, '0');
    const maxAmount = decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : digits;
    const dailySuggested = button.dataset.daily || '';
    const name = button.dataset.name || 'الإيجار';

    supplierModal(`
      <div style="background:var(--surface-soft);border:1px solid var(--line);border-radius:var(--r-control);padding:var(--sp-12) var(--sp-12);margin-bottom:var(--sp-12);display:flex;justify-content:space-between;align-items:center;">
        <div>
          <span style="font-size:var(--fs-12);color:var(--muted);font-weight:var(--fw-semibold);">سداد التزام شهري:</span>
          <h3 style="margin:var(--sp-2) 0 0;font-size:var(--fs-16);font-weight:var(--fw-semibold);color:var(--ink);">${escapeHtml(name)}</h3>
        </div>
        <div style="text-align:end;">
          <span style="font-size:var(--fs-12);color:var(--muted);font-weight:var(--fw-semibold);">المتبقي غير المسدد</span>
          <div style="font-size:var(--fs-14);font-weight:var(--fw-semibold);color:var(--danger-ink);">${maxAmount} ${state.data.company.currency}</div>
        </div>
      </div>

      <label style="font-weight:var(--fw-semibold);font-size:var(--fs-13);color:var(--ink);">المبلغ المراد سداده الآن (${state.data.company.currency}):
        <input name="amount" inputmode="decimal" value="${dailySuggested}" max="${maxAmount}" required autofocus style="font-weight:var(--fw-semibold);font-size:var(--fs-20);height:46px;color:var(--purple);padding:0 var(--sp-12);margin-top:var(--sp-4);border-radius:var(--r-control);">
        <small style="display:block;margin-top:var(--sp-4);font-size:var(--fs-12);color:var(--muted);">المقسومة اليومية المقترحة لهذا الشهر: <strong>${dailySuggested} ${state.data.company.currency}</strong> (يمكنك تعديل المبلغ لما يناسبك).</small>
      </label>

      <div class="form-grid" style="margin-top:var(--sp-12);">
        <label style="font-weight:var(--fw-semibold);font-size:var(--fs-13);color:var(--ink);">طريقة الدفع (الخصم من):
          <select name="paymentMethod" style="height:42px;border-radius:var(--r-control);">
            <option value="CASH_DRAWER">الدرج النقدي</option>
            <option value="CASH_SAFE">الخزينة</option>
            <option value="BANK_TRANSFER">تحويل بنكي</option>
          </select>
        </label>
        <label style="font-weight:var(--fw-semibold);font-size:var(--fs-13);color:var(--ink);">بيان وملاحظات:
          <input name="referenceNumber" maxlength="80" value="سداد دفعة" style="height:42px;border-radius:var(--r-control);">
        </label>
      </div>

      <div style="margin-top:var(--sp-12);padding:var(--sp-8) var(--sp-12);background:var(--success-tint);border:1px solid var(--success-tint);border-radius:var(--r-control);font-size:var(--fs-12);color:var(--success-ink);display:flex;align-items:center;gap:var(--sp-8);">
        
        <span>المبلغ الذي تدفعه وتؤكده هنا فقط هو ما سيتم خصمه فورياً من أرباح المتجر وخزينة النقدية.</span>
      </div>

      <input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">
    `,
    'monthly-payment-form',
    `/api/monthly-expenses/${button.dataset.actual}/payments`,
    (data) => ({ ...data, amount: toMinor(data.amount, decimals), tzOffset: new Date().getTimezoneOffset() }),
    'تم تسجيل السداد بنجاح وخصمه من أرباح المتجر');
  }));
}

function computeSystemAlerts(data) {
  const lowStock = data?.lowStock ?? [];
  const suppliersDue = (data?.suppliers ?? []).filter((s) => {
    const due = s?.balanceDue !== undefined
      ? BigInt(s.balanceDue)
      : (Array.isArray(s?.purchases) ? s.purchases : []).reduce((sum, p) => sum + BigInt(p?.remainingAmount?.amount ?? 0), 0n);
    return due> 0n;
  });
  const monthlyDue = (data?.monthlyExpenses ?? []).filter((m) => m?.actual && BigInt(m.actual?.remainingAmount?.amount ?? 0)> 0n);
  const backupSafety = data?.capabilities?.canManageBackups ? data?.backupSafety : null;
  const safetyWarnings = [];
  if (backupSafety) {
    if (!backupSafety.integrityOk) {
      safetyWarnings.push({
        code: 'INTEGRITY',
        title: 'تحذير سلامة قاعدة البيانات',
        detail: 'تم رصد مشكلة سلامة في آخر فحص، يرجى مراجعة الأمان واستعادة أحدث نسخة احتياطية.',
      });
    }
    if (!backupSafety.mirrorPath) {
      safetyWarnings.push({
        code: 'MIRROR_UNCONFIGURED',
        title: 'النسخ الاحتياطي الخارجي غير مفعّل',
        detail: 'اربط مجلد خارجي (فلاشة / هارد إضافي / OneDrive) لحماية بياناتك لو حصل عطل في الجهاز.',
      });
    } else if (!backupSafety.mirrorConnected || backupSafety.lastMirrorStatus === 'DISCONNECTED' || backupSafety.lastMirrorStatus === 'ERROR') {
      safetyWarnings.push({
        code: 'MIRROR_DISCONNECTED',
        title: 'تنبيه المزامنة الخارجية للنسخ الاحتياطي',
        detail: backupSafety.lastMirrorStatus === 'ERROR'
          ? 'حدث خطأ أثناء نسخ البيانات للمسار الخارجي، تأكد من الصلاحيات والمسار.'
          : 'الفلاشة أو المجلد الخارجي غير متصل حالياً لإتمام النسخ الاحتياطي التلقائي.',
      });
    }
  }
  const lowStockCount = data?.summary?.lowStockCount ?? lowStock.length;
  const totalCount = lowStockCount + suppliersDue.length + monthlyDue.length + safetyWarnings.length;
  return { lowStock, lowStockCount, suppliersDue, monthlyDue, safetyWarnings, totalCount };
}

function showNotificationsModal() {
  const root = getModalRoot();
  const { lowStock, suppliersDue, monthlyDue, safetyWarnings, totalCount: totalAlerts } = computeSystemAlerts(state.data);
  const caps = state.data.capabilities ?? {};
  const currency = state.data.company?.currency ?? 'EGP';
  const decimals = currencyDecimals(currency);

  root.innerHTML = `
    <div class="modal-backdrop">
      <section class="modal-card" style="width:min(640px, 94vw);" role="dialog" aria-modal="true" aria-labelledby="notifications-modal-title">
        <div class="modal-heading">
          <div style="display:flex;align-items:center;gap:var(--sp-12);">
            <span class="status-pill ${totalAlerts> 0 ? 'status-low' : 'status-complete'}" style="font-weight:var(--fw-semibold);font-size:var(--fs-12);padding:var(--sp-4) var(--sp-12);border-radius:var(--r-control);">${totalAlerts> 0 ? `${totalAlerts} تنبيه` : 'إشعارات'}</span>
            <div>
              <h2 id="notifications-modal-title" style="margin:0;font-size:var(--fs-16);font-weight:var(--fw-semibold);color:var(--ink);">مركز الإشعارات والتنبيهات</h2>
              <p style="margin:var(--sp-2) 0 0;font-size:var(--fs-12);color:var(--muted);">${totalAlerts> 0 ? `لديك ${totalAlerts} تنبيه يتطلب المتابعة` : 'جميع الحسابات والمخزون في حالة ممتازة'}</p>
            </div>
          </div>
          <button type="button" class="modal-close" data-close-notifications data-close-modal aria-label="إغلاق">×</button>
        </div>

        <div class="modal-body" style="display:grid;gap:var(--sp-12);">
          ${lowStock.length ? `
            <div class="notif-alert-box notif-alert-amber">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);margin-bottom:var(--sp-8);">
                <strong class="notif-title" style="font-size:var(--fs-13);display:inline-flex;align-items:center;gap:var(--sp-4);">نواقص المخزون (${lowStock.length} موديل وصل لحد الطلب)</strong>
                ${caps.canViewInventory ? `<button type="button" class="button button-sm button-secondary" data-nav-to="inventory" style="font-size:var(--fs-12);padding:var(--sp-2) var(--sp-8);height:28px;">فتح المخزون</button>` : ''}
              </div>
              <div style="display:grid;gap:var(--sp-4);max-height:170px;overflow-y:auto;font-size:var(--fs-12);">
                ${lowStock.slice(0, 12).map((p) => {
                  const qty = Array.isArray(p.variants)
                    ? p.variants.reduce((sum, v) => sum + BigInt(v?.quantity ?? 0), 0n)
                    : (p.quantity ?? '0');
                  const productName = p.productName ?? p.name ?? 'منتج غير مسمى';
                  const sku = p.sku ?? '';
                  const lowNote = p.lowVariantCount ? ` · ${p.lowVariantCount} مقاس/نسخة ناقصة` : '';
                  return `<div class="notif-divider" style="display:flex;justify-content:space-between;align-items:center;gap:var(--sp-8);padding:var(--sp-4) 0;"><span>• <strong>${escapeHtml(productName)}</strong>${sku ? ` (${escapeHtml(sku)})` : ''}${escapeHtml(lowNote)}</span><span style="font-weight:var(--fw-semibold);white-space:nowrap;">المتبقي: ${qty} قطعة</span></div>`;
                }).join('')}
              </div>
            </div>
          ` : ''}

          ${suppliersDue.length ? `
            <div class="notif-alert-box notif-alert-rose">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);margin-bottom:var(--sp-8);">
                <strong class="notif-title" style="font-size:var(--fs-13);display:inline-flex;align-items:center;gap:var(--sp-4);">مستحقات للتجار غير مسددة (${suppliersDue.length} تاجر)</strong>
                ${caps.canManageCatalog ? `<button type="button" class="button button-sm button-secondary" data-nav-to="suppliers" style="font-size:var(--fs-12);padding:var(--sp-2) var(--sp-8);height:28px;">فتح التجار</button>` : ''}
              </div>
              <div style="display:grid;gap:var(--sp-4);max-height:170px;overflow-y:auto;font-size:var(--fs-12);">
                ${suppliersDue.map((s) => {
                  const due = s?.balanceDue !== undefined
                    ? BigInt(s.balanceDue)
                    : (Array.isArray(s?.purchases) ? s.purchases : []).reduce((sum, p) => sum + BigInt(p?.remainingAmount?.amount ?? 0), 0n);
                  return `<div class="notif-divider" style="display:flex;justify-content:space-between;align-items:center;gap:var(--sp-8);padding:var(--sp-4) 0;"><span>• <strong>${escapeHtml(s.name)}</strong></span><span class="notif-amount" style="font-weight:var(--fw-semibold);white-space:nowrap;">متبقي: ${money({ amount: due.toString(), currency, decimals })}</span></div>`;
                }).join('')}
              </div>
            </div>
          ` : ''}

          ${monthlyDue.length ? `
            <div class="notif-alert-box notif-alert-purple">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);margin-bottom:var(--sp-8);">
                <strong class="notif-title" style="font-size:var(--fs-13);display:inline-flex;align-items:center;gap:var(--sp-4);">التزامات شهرية مستحقة السداد (${monthlyDue.length} بند)</strong>
                ${caps.canViewMonthlyExpenses ? `<button type="button" class="button button-sm button-secondary" data-nav-to="monthly-expenses" style="font-size:var(--fs-12);padding:var(--sp-2) var(--sp-8);height:28px;">فتح المصروفات</button>` : ''}
              </div>
              <div style="display:grid;gap:var(--sp-4);max-height:170px;overflow-y:auto;font-size:var(--fs-12);">
                ${monthlyDue.map((m) => `
                  <div class="notif-divider" style="display:flex;justify-content:space-between;align-items:center;gap:var(--sp-8);padding:var(--sp-4) 0;">
                    <span>• <strong>${escapeHtml(m.name)}</strong>${m.category ? ` (${escapeHtml(m.category)})` : ''}</span>
                    <span class="notif-amount" style="font-weight:var(--fw-semibold);white-space:nowrap;">متبقي: ${money(m.actual.remainingAmount)}</span>
                  </div>
                `).join('')}
              </div>
            </div>
          ` : ''}

          ${safetyWarnings.length ? `
            <div class="notif-alert-box ${safetyWarnings.some((w) => w.code === 'INTEGRITY') ? 'notif-alert-rose' : 'notif-alert-amber'}">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-8);margin-bottom:var(--sp-8);">
                <strong class="notif-title" style="font-size:var(--fs-13);display:inline-flex;align-items:center;gap:var(--sp-4);">أمان وحماية البيانات (${safetyWarnings.length})</strong>
                ${caps.canManageBackups ? `<button type="button" class="button button-sm button-secondary" data-nav-to="backups" style="font-size:var(--fs-12);padding:var(--sp-2) var(--sp-8);height:28px;">فتح الأمان والنسخ</button>` : ''}
              </div>
              <div style="display:grid;gap:var(--sp-4);font-size:var(--fs-12);">
                ${safetyWarnings.map((w) => `
                  <div class="notif-divider" style="display:grid;gap:var(--sp-2);padding:var(--sp-4) 0;">
                    <strong>• ${escapeHtml(w.title)}</strong>
                    <span style="opacity:.9;">${escapeHtml(w.detail)}</span>
                  </div>
                `).join('')}
              </div>
            </div>
          ` : ''}

          ${!totalAlerts ? `
            <div class="state-block">
              <strong>لا توجد تنبيهات حالية</strong>
              <p>المخزون وفواتير التجار والالتزامات الشهرية منتظمة.</p>
            </div>
          ` : ''}
        </div>

        <div class="modal-actions">
          <button type="button" class="button button-secondary" data-close-notifications data-close-modal>إغلاق</button>
        </div>
      </section>
    </div>
  `;

  root.querySelectorAll('[data-close-notifications], [data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));
  root.querySelectorAll('[data-nav-to]').forEach((b) => b.addEventListener('click', () => {
    state.page = b.dataset.navTo;
    root.innerHTML = '';
    render();
  }));
}

function currencyDecimals(currency) {
  return ['JPY', 'KRW'].includes(currency) ? 0 : ['KWD', 'BHD', 'OMR', 'JOD'].includes(currency) ? 3 : 2;
}

function bindShell() {
  document.querySelector('#global-notifications-btn, .notification-button')?.addEventListener('click', (event) => {
    event.preventDefault();
    try {
      showNotificationsModal();
    } catch (error) {
      toast(error?.message || 'تعذر فتح مركز الإشعارات', 'error');
    }
  });
  document.querySelector('#header-attendance-btn')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await api('/api/attendance/check-in', {
        method: 'POST',
        body: JSON.stringify({ tzOffset: new Date().getTimezoneOffset() }),
      });
      toast('تم تسجيل حضورك اليوم بنجاح');
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      render();
    } catch (error) {
      toast(error.message, 'error');
      btn.disabled = false;
    }
  });
  document.querySelector('#banner-development-reset')?.addEventListener('click', showDevelopmentResetModal);
  document.querySelector('#dismiss-access-denied')?.addEventListener('click', () => {
    state.accessDeniedNotice = '';
    render();
  });
  document.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', async () => {
    closeAccountMenu();
    const targetPage = button.dataset.page;
    if (!isPageAuthorized(targetPage)) {
      state.accessDeniedNotice = 'غير مصرح بالوصول إلى هذه الصفحة بهذه الصلاحية';
      toast(state.accessDeniedNotice, 'error');
      render();
      return;
    }
    state.accessDeniedNotice = '';
    state.page = targetPage;
    state.query = '';
    render();
  }));
  document.querySelector('#store-select')?.addEventListener('change', async (event) => {
    const selectEl = event.currentTarget;
    const previousStoreId = state.data?.selectedStoreId ?? '';
    try {
      invalidateFinancialCaches();
      state.salesHistoryTotal = 0;
      state.monthlyDirectExpensesKey = null;
      state.monthlyDirectExpenses = null;
      state.monthlyDirectExpensesError = null;
      resetStocktakeUiState();
      await loadData(selectEl.value);
      restorePendingCheckoutForStore();
      render();
    } catch (error) {
      selectEl.value = previousStoreId;
      toast(error.message, 'error');
      render();
    }
  });
  document.querySelector('#change-password')?.addEventListener('click', () => { closeAccountMenu(); showChangePasswordModal(); });
  const accountMenu = document.querySelector('#account-menu');
  const accountToggle = document.querySelector('#account-menu-toggle');
  accountToggle?.addEventListener('click', () => {
    if (!accountMenu.hidden) { closeAccountMenu(); return; }
    accountMenu.hidden = false;
    accountToggle.setAttribute('aria-expanded', 'true');
    document.querySelector('.sidebar')?.classList.add('account-menu-open');
  });
  document.querySelector('#theme-toggle')?.addEventListener('click', (event) => {
    const theme = getTheme() === 'dark' ? 'light' : 'dark';
    setTheme(theme);
    event.currentTarget.innerHTML = `${icon(theme === 'dark' ? 'sun' : 'moon', 17)}<span>${theme === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن'}</span>`;
  });
  document.querySelector('#logout-button')?.addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    state.data = null;
    state.cart = [];
    state.cartDiscountRaw = '';
    state.cartIdempotencyKey = null;
    state.pendingCheckout = null;
    state.pendingOrderAgainProductId = null;
    state.showArchivedSuppliers = false;
    state.accessDeniedNotice = '';
    state.shiftPreset = 'today';
    state.shiftFrom = null;
    state.shiftTo = null;
    state.shiftsData = null;
    state.salesPreset = 'today';
    state.salesFrom = null;
    state.salesTo = null;
    state.salesHistory = null;
    state.salesSummary = null;
    state.salesSummaryKey = null;
    state.supplierDatePreset = 'today';
    state.supplierFrom = null;
    state.supplierTo = null;
    state.supplierSearch = '';
    invalidateFinancialCaches();
    state.financialMapRange = 'today';
    state.financialMap = null;
    state.financialMapKey = null;
    state.plRange = null;
    state.reportFrom = null;
    state.reportTo = null;
    state.analyticsRange = null;
    state.analyticsFrom = null;
    state.analyticsTo = null;
    state.growthViewMode = null;
    resetStocktakeUiState();
    state.licenseBypassForBackups = false;
    state.license = await api('/api/license/status').catch(() => state.license);
    render();
  });
  const search = document.querySelector('#global-search');
  search?.addEventListener('input', (event) => { state.query = event.target.value; const cursor = event.target.selectionStart; render(); const next = document.querySelector('#global-search'); next?.focus(); next?.setSelectionRange(cursor, cursor); });
  search?.addEventListener('keydown', async (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const term = state.query.trim();
    if (!term) { state.page = 'inventory'; render(); return; }
    try {
      const params = new URLSearchParams({ storeId: state.data.selectedStoreId, offset: '0', limit: '100', search: term });
      const result = await api(`/api/sales?${params.toString()}`);
      if (result.payload.total> 0) {
        state.salesHistorySearch = term;
        state.salesHistory = result.payload.sales;
        state.salesHistoryTotal = result.payload.total;
        state.salesPreset = 'all';
        state.salesFrom = '';
        state.salesTo = '';
        state.page = 'sales';
      } else {
        state.page = 'inventory';
      }
      render();
    } catch (error) { toast(error.message, 'error'); }
  });
  if (state.page === 'inventory') bindInventory();
  if (state.page === 'stocktake') bindStocktake();
  if (state.page === 'pos') bindPos();
  if (state.page === 'suppliers') bindSuppliers();
  if (state.page === 'sales') { bindReturns(); bindSalesHistory(); }
  bindSaleInvoiceButtons();
  if (state.page === 'monthly-expenses' || state.page === 'expenses') bindExpenses();
  if (state.page === 'financial-map') bindFinancialMap();
  if (state.page === 'reports') bindProfitLoss();
  if (state.page === 'top-products') bindTopProducts();
  if (state.page === 'backups') bindBackups();
  if (state.page === 'license') bindLicenseView();
  if (state.page === 'shifts') bindShifts(); if (state.page === 'users') bindUsers(); if (state.page === 'audit-logs') bindAuditLogs(); if (state.page === 'accounting') bindAccounting();
  document.querySelector('#license-return-activation-btn')?.addEventListener('click', () => {
    state.licenseBypassForBackups = false;
    state.page = 'dashboard';
    render();
  });
  document.querySelector('#header-start-shift-btn')?.addEventListener('click', () => {
    showStartShiftModal();
  });
  document.querySelector('#header-end-shift-btn')?.addEventListener('click', () => {
    showEndShiftModal();
  });
  document.querySelectorAll('[data-cash-drop]').forEach((btn) => btn.addEventListener('click', () => {
    showTreasuryTransferModal({ fromAccount: '1010', toAccount: '1015' });
  }));
  document.querySelectorAll('[data-expand-row]').forEach((btn) => btn.addEventListener('click', () => {
    const key = btn.dataset.expandRow;
    const detailRow = [...document.querySelectorAll('[data-detail-row]')].find((el) => el.dataset.detailRow === key);
    if (detailRow) detailRow.hidden = !detailRow.hidden;
  }));
  if (!shortcutsBound) {
    document.addEventListener('keydown', handleShortcuts);
    shortcutsBound = true;
  }
}

function bindAuditLogs() { const key = `${state.data.selectedStoreId}:audit`; if (state.auditLogsKey === key && state.auditLogs) return; state.auditLogsKey = key; void api(`/api/audit-logs?storeId=${encodeURIComponent(state.data.selectedStoreId)}&limit=100`).then((result) => { state.auditLogs = result.entries; state.auditChainVerification = result.chainVerification; render(); }).catch((error) => { state.auditLogsKey = null; toast(error.message, 'error'); }); }
async function showThermalReceiptModal(saleId) {
  try {
    const { receipt } = await api(`/api/sales/${encodeURIComponent(saleId)}/receipt?width=80mm`);
    const root = getModalRoot();
    const formattedDate = formatDateTimeInTz(receipt.createdAt, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });

    root.innerHTML = `
      <div class="modal-backdrop">
        <section class="modal-card thermal-receipt-dialog" role="dialog" aria-modal="true" aria-labelledby="thermal-preview-title">
          <div class="modal-heading">
            <div style="display:flex;align-items:center;gap:var(--sp-8);">
              <span class="thermal-receipt-chip">إيصال حراري ${escapeHtml(receipt.width || '80mm')}</span>
              <h2 id="thermal-preview-title" style="margin:0;font-size:var(--fs-16);font-weight:var(--fw-semibold);">معاينة الإيصال قبل الطباعة</h2>
            </div>
            <button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button>
          </div>

          <div class="modal-body thermal-receipt-body">
            <div class="thermal-receipt-paper" id="printable-thermal-receipt">
              <div class="thermal-header">
                <div class="thermal-store-name">${escapeHtml(receipt.companyName)}</div>
                ${receipt.storeName ? `<div class="thermal-branch-name">${escapeHtml(receipt.storeName)}</div>` : ''}
                <div class="thermal-receipt-num">إيصال رقم: #${escapeHtml(receipt.saleNumber)}</div>
              </div>

              <div class="thermal-divider-dashed"></div>

              <div class="thermal-meta-list">
                <div class="thermal-meta-row">
                  <span>التاريخ والوقت:</span>
                  <strong>${formattedDate}</strong>
                </div>
                <div class="thermal-meta-row">
                  <span>الكاشير المسؤول:</span>
                  <strong>${escapeHtml(receipt.cashierName)}</strong>
                </div>
                ${receipt.customerName ? `
                  <div class="thermal-meta-row">
                    <span>العميل:</span>
                    <strong>${escapeHtml(receipt.customerName)}</strong>
                  </div>
                ` : ''}
              </div>

              <div class="thermal-divider-dashed"></div>

              <table class="thermal-items-table">
                <thead>
                  <tr>
                    <th style="text-align:start;">الصنف</th>
                    <th style="text-align:center;">الكمية</th>
                    <th style="text-align:center;">السعر</th>
                    <th style="text-align:end;">إجمالي السطر</th>
                  </tr>
                </thead>
                <tbody>
                  ${receipt.items.map((item) => `
                    <tr>
                      <td class="thermal-item-desc">
                        <strong>${escapeHtml(item.productName)}</strong>
                        ${item.sku ? `<small class="thermal-sku">${escapeHtml(item.sku)}</small>` : ''}
                      </td>
                      <td style="text-align:center;font-weight:var(--fw-semibold);">${escapeHtml(item.quantity)}</td>
                      <td style="text-align:center;">${money(item.unitPrice)}</td>
                      <td style="text-align:end;font-weight:var(--fw-semibold);">${money(item.lineSubtotal ?? item.lineTotal)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>

              <div class="thermal-divider-dashed"></div>

              <div class="thermal-totals">
                ${receipt.discountTotal && BigInt(receipt.discountTotal.amount || '0') > 0n ? `
                  <div class="thermal-total-row">
                    <span>المجموع قبل الخصم:</span>
                    <span>${money(receipt.subtotal)}</span>
                  </div>
                  <div class="thermal-total-row" style="color:var(--danger-ink);">
                    <span>الخصم:</span>
                    <strong>- ${money(receipt.discountTotal)}</strong>
                  </div>
                ` : ''}
                <div class="thermal-total-row main">
                  <span>الإجمالي الأساسي:</span>
                  <strong class="thermal-grand-total">${money(receipt.total)}</strong>
                </div>
                ${receipt.returnedAmount && BigInt(receipt.returnedAmount.amount || '0')> 0n ? `
                  <div class="thermal-total-row" style="color:var(--danger-ink);">
                    <span>المرتجعات:</span>
                    <strong>- ${money(receipt.returnedAmount)}</strong>
                  </div>
                  <div class="thermal-total-row main">
                    <span>الصافي بعد المرتجع:</span>
                    <strong class="thermal-grand-total">${money(receipt.netTotal)}</strong>
                  </div>
                ` : ''}
                <div class="thermal-total-row">
                  <span>المدفوع:</span>
                  <span>${money(receipt.paidTotal)}</span>
                </div>
                ${Array.isArray(receipt.payments) && receipt.payments.length> 0 ? `
                  <div style="margin:var(--sp-4) 0 var(--sp-4);padding-inline-start:var(--sp-8);border-inline-start:2px solid var(--line);display:grid;gap:var(--sp-2);">
                    ${receipt.payments.map((p) => `
                      <div class="thermal-total-row" style="font-size:var(--fs-12);color:var(--muted);">
                        <span>• ${escapeHtml(methodLabel(p.method))}:</span>
                        <strong>${money(p.amount)}</strong>
                      </div>
                    `).join('')}
                  </div>
                ` : ''}
                <div class="thermal-total-row">
                  <span>المتبقي (الباقي):</span>
                  <span>${money(receipt.changeGiven)}</span>
                </div>
              </div>

              <div class="thermal-divider-dashed"></div>

              <div class="thermal-footer">
                <p>شكرًا لزيارتكم.</p>
                <small>نسخة إلكترونية مطابقة لطابعة الكاشير</small>
              </div>
            </div>
          </div>

          <div class="modal-actions" style="margin:0; padding:var(--sp-16) var(--sp-24); border-top:1px solid var(--line); display:flex; justify-content:space-between; align-items:center;">
            <button type="button" class="button button-secondary" data-close-modal>إغلاق</button>
            <button type="button" class="button button-primary" id="confirm-thermal-print" style="font-weight:var(--fw-semibold);">
              طباعة الإيصال الآن
            </button>
          </div>
        </section>
      </div>`;
    root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));
    root.querySelector('#confirm-thermal-print')?.addEventListener('click', () => window.print());
  } catch (error) {
    toast(error.message, 'error');
  }
}
function renderTreasuryOverviewPanel() {
  const balances = state.data?.treasuryBalances;
  if (!balances) return '';
  const isOwner = state.data?.user?.role === 'OWNER';
  const canTransfer = ['OWNER', 'STORE_MANAGER'].includes(state.data?.user?.role);
  const showOpeningCashBtn = isOwner && !state.data?.openingBalanceEntry;
  return `
    <section class="panel compact-panel treasury-overview-panel">
      <div class="treasury-inline-list">
        <span class="treasury-inline-item"><small>الدرج النقدي:</small><strong><bdi>${money(balances.drawer)}</bdi></strong></span>
        <span class="treasury-inline-item"><small>الخزينة:</small><strong><bdi>${money(balances.safe)}</bdi></strong></span>
        <span class="treasury-inline-item"><small>المحفظة:</small><strong><bdi>${money(balances.bank)}</bdi></strong></span>
      </div>
      <div class="table-actions-inline">
        ${showOpeningCashBtn ? `<button type="button" class="button button-secondary button-sm" id="opening-cash-balance-btn">${icon('plus', 15)} الرصيد الافتتاحي</button>` : ''}
        ${canTransfer ? `<button type="button" class="button button-primary button-sm" id="treasury-transfer-btn">تحويل بين الحسابات</button>` : ''}
      </div>
    </section>
  `;
}

function showOpeningCashModal() {
  if (state.data?.user?.role !== 'OWNER' || state.data?.openingBalanceEntry) return;
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const today = localDateIso();
  supplierModal(
    `<p>أدخل الرصيد النقدي الافتتاحي للفرع لمرة واحدة بقيد متوازن.</p>
     <div class="form-grid">
       <label>الدرج النقدي (<bdi>${currency}</bdi>)<input name="cashDrawer" inputmode="decimal" value="0.00" required autofocus></label>
       <label>الخزينة (<bdi>${currency}</bdi>)<input name="cashSafe" inputmode="decimal" value="0.00" required></label>
     </div>
     <div class="form-grid">
       <label>المحفظة (<bdi>${currency}</bdi>)<input name="bank" inputmode="decimal" value="0.00" required></label>
       <label>تاريخ القيد الافتتاحي<input name="entryDate" type="date" value="${today}" required></label>
     </div>
     <label>ملاحظات (اختياري)<input name="notes" maxlength="300" placeholder="رصيد بداية التشغيل"></label>
     <input type="hidden" name="storeId" value="${state.data.selectedStoreId}">
     <input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`,
    'opening-cash-form',
    '/api/accounting/opening-balances',
    (data) => ({
      storeId: data.storeId,
      idempotencyKey: data.idempotencyKey,
      entryDate: data.entryDate,
      cashDrawer: toMinor(data.cashDrawer || '0', decimals),
      cashSafe: toMinor(data.cashSafe || '0', decimals),
      bank: toMinor(data.bank || '0', decimals),
      ...(String(data.notes ?? '').trim() ? { notes: String(data.notes).trim() } : {}),
    }),
    'تم تسجيل الرصيد الافتتاحي بنجاح',
  );
}

function showTreasuryTransferModal({ fromAccount = '1010', toAccount = '1015' } = {}) {
  if (!canPerformCashDrop()) return;
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  const accountOpts = [
    ['1010', 'الدرج النقدي'],
    ['1015', 'الخزينة'],
    ['1020', 'المحفظة'],
  ];
  supplierModal(
    `<p>تحويل النقدية بين الدرج النقدي والخزينة والمحفظة مع ترحيل فوري.</p>
     <label>من حساب<select name="fromAccount" required>${accountOpts.map(([val, lbl]) => `<option value="${val}" ${fromAccount === val ? 'selected' : ''}>${lbl}</option>`).join('')}</select></label>
     <label>إلى حساب<select name="toAccount" required>${accountOpts.map(([val, lbl]) => `<option value="${val}" ${toAccount === val ? 'selected' : ''}>${lbl}</option>`).join('')}</select></label>
     <label>المبلغ (<bdi>${currency}</bdi>)<input name="amount" inputmode="decimal" required autofocus></label>
     <label>ملاحظات (اختياري)<input name="notes" maxlength="300" placeholder="سحب للخزينة"></label>
     <input type="hidden" name="storeId" value="${state.data.selectedStoreId}">
     <input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`,
    'treasury-transfer-form',
    '/api/accounting/treasury-transfer',
    (data) => ({ ...data, amount: toMinor(data.amount, decimals) }),
    'تم تحويل المبلغ بنجاح',
  );
}

function bindAccounting() { const decimals = currencyDecimals(state.data.company.currency); document.querySelectorAll('#opening-cash-balance-btn').forEach((btn) => btn.addEventListener('click', () => { showOpeningCashModal(); })); document.querySelectorAll('#treasury-transfer-btn').forEach((btn) => btn.addEventListener('click', () => { showTreasuryTransferModal({ fromAccount: '1010', toAccount: '1015' }); })); document.querySelectorAll('#close-shift-btn').forEach((btn) => btn.addEventListener('click', () => { const bookLabel = state.data.drawerBookBalance ? money(state.data.drawerBookBalance) : '—'; supplierModal(`<p>الرصيد الدفتري الحالي للدرج النقدي: <strong><bdi>${bookLabel}</bdi></strong>. أدخل النقدية الفعلية المعدودة في الدرج لتسوية الفرق.</p><label>النقدية الفعلية في الدرج (<bdi>${state.data.company.currency}</bdi>)<input name="actualCashAmount" inputmode="decimal" required></label><label>ملاحظات التقفيل (اختياري)<input name="notes" maxlength="300"></label><input type="hidden" name="storeId" value="${state.data.selectedStoreId}"><input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`, 'shift-close-form', '/api/accounting/shift-close', (data) => ({ ...data, actualCashAmount: toMinor(data.actualCashAmount, decimals) }), 'تم تقفيل الشيفت وتسوية رصيد الدرج النقدي'); })); document.querySelectorAll('.close-period-btn').forEach((btn) => btn.addEventListener('click', async () => { const accepted = await showConfirmModal({ title: 'إقفال الفترة المحاسبية', message: `هل تريد إقفال الفترة المحاسبية (${btn.dataset.periodName}) نهائيًا؟ لا يمكن تسجيل قيود بتاريخ قديم داخلها بعد الإقفال.`, confirmText: 'تأكيد الإقفال', cancelText: 'إلغاء', danger: true }); if (!accepted) return; btn.disabled = true; try { await api('/api/accounting/periods/close', { method: 'POST', skipConfirm: true, body: JSON.stringify({ periodId: btn.dataset.periodId }) }); await loadData(state.data.selectedStoreId); render(); toast('تم إقفال الفترة المحاسبية بنجاح'); } catch (error) { toast(error.message, 'error'); btn.disabled = false; } })); }
function backupView() {
  const daily = state.dailyBackups;
  const backupsList = daily?.backups ?? [];
  const integrity = daily?.integrity;
  const mirror = daily?.mirror;
  const startupRecovery = daily?.startupRecovery;
  const formatBytes = (bytes) => {
    const n = Number(bytes) || 0;
    if (n>= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${Math.max(1, Math.round(n / 1024))} KB`;
  };
  const mirrorStatus = mirror?.lastMirrorStatus ?? 'UNCONFIGURED';
  const mirrorBadgeClass = mirrorStatus === 'OK' ? 'kpi-tag-green' : mirrorStatus === 'DISCONNECTED' || mirrorStatus === 'ERROR' ? 'kpi-tag-red' : 'kpi-tag-amber';
  const mirrorBadgeLabel = mirrorStatus === 'OK' ? 'مؤمّن ومتصل' : mirrorStatus === 'DISCONNECTED' ? 'غير متصل' : mirrorStatus === 'ERROR' ? 'خطأ مزامنة' : 'غير مُعد';
  const latestBackup = daily?.latestBackup ?? backupsList[0] ?? null;
  const suggestions = mirror?.suggestedDestinations ?? [];

  return `<div class="page-heading-row"><div><p class="page-lead">حفظ تلقائي يومي لبيانات متجرك، مع إمكانية النسخ لمجلد خارجي والاستعادة في أي وقت.</p></div><button type="button" class="button button-primary button-sm" id="run-daily-backup-now">${icon('plus', 16)} حفظ نسخة يومية فورية الآن</button></div>

    ${startupRecovery?.startupRecoveryInfo?.recovered ? `
      <div class="safety-alert-banner safety-alert-recovered">
        <div class="safety-alert-copy">
          <strong>استرداد تلقائي ناجح بعد عطل مفاجئ</strong>
          <span>قام النظام بعزل الملف التالف واستعادة أحدث نسخة سليمة (${escapeHtml(startupRecovery.startupRecoveryInfo.restoredFrom)}) بتاريخ ${formatDateTime(startupRecovery.startupRecoveryInfo.at)}.</span>
        </div>
      </div>
    ` : ''}

    <div class="compact-kpi-grid">
      ${(() => {
        const integrityFailed = Boolean(state.dailyBackupsError);
        const integrityOk = !integrityFailed && integrity?.quickCheckOk === true;
        const integrityWarn = !integrityFailed && integrity?.quickCheckOk === false;
        const cardCls = integrityFailed || integrityWarn ? 'compact-kpi-negative' : integrityOk ? 'compact-kpi-positive' : '';
        const tagCls = integrityFailed || integrityWarn ? 'kpi-tag-red' : integrityOk ? 'kpi-tag-green' : 'kpi-tag-amber';
        const tagText = integrityFailed ? 'فشل الفحص' : integrityWarn ? 'تحذير' : integrityOk ? 'سليمة 100%' : 'لم يتم الفحص';
        const valText = integrityFailed ? 'تعذر التحقق' : integrityWarn ? 'تحتاج مراجعة' : integrityOk ? 'حفظ فوري آمن' : 'لم يتم الفحص';
        const noteText = integrityFailed ? escapeHtml(state.dailyBackupsError) : 'تُحفظ كل عملية فورًا مع فحص تلقائي للبيانات عند الفتح.';
        return `<article class="compact-kpi-card ${cardCls}">
        <div class="compact-kpi-top">
          <span>حماية انقطاع الكهرباء</span>
          <span class="kpi-tag ${tagCls}">${tagText}</span>
        </div>
        <strong class="compact-kpi-value">${valText}</strong>
        <small>${noteText}</small>
      </article>`;
      })()}

      <article class="compact-kpi-card ${state.dailyBackupsError ? 'compact-kpi-negative' : ''}">
        <div class="compact-kpi-top">
          <span>النسخ اليومي التلقائي</span>
          <span class="kpi-tag ${state.dailyBackupsError ? 'kpi-tag-red' : 'kpi-tag-indigo'}">${state.dailyBackupsError ? 'تعذر التحميل' : `${backupsList.length} / ${daily?.retentionDays ?? 30} يوم`}</span>
        </div>
        <strong class="compact-kpi-value">${state.dailyBackupsError ? 'تعذر التحميل' : (latestBackup ? escapeHtml(latestBackup.date) : 'جاري التجهيز')}</strong>
        <small>${state.dailyBackupsError ? `${escapeHtml(state.dailyBackupsError)} <button type="button" class="text-action" data-retry-backups>إعادة المحاولة</button>` : (latestBackup ? `آخر تحديث: ${formatTimeInTz(latestBackup.updatedAt ?? latestBackup.createdAt)} · يتحدث كل ${daily?.refreshMinutes ?? 30} دقيقة` : 'يتم الحفظ تلقائيًا عند العمل وعند الإغلاق')}</small>
      </article>

      <article class="compact-kpi-card ${state.dailyBackupsError ? 'compact-kpi-negative' : (mirrorStatus === 'OK' ? 'compact-kpi-positive' : mirrorStatus === 'DISCONNECTED' || mirrorStatus === 'ERROR' ? 'compact-kpi-negative' : '')}">
        <div class="compact-kpi-top">
          <span>النسخة الخارجية (ضد تلف الجهاز)</span>
          <span class="kpi-tag ${state.dailyBackupsError ? 'kpi-tag-red' : mirrorBadgeClass}">${state.dailyBackupsError ? 'تعذر التحميل' : mirrorBadgeLabel}</span>
        </div>
        <strong class="compact-kpi-value" style="font-size:var(--fs-14);">${state.dailyBackupsError ? 'تعذر تحميل حالة النسخة الخارجية' : (mirror?.mirrorPath ? escapeHtml(mirror.mirrorPath) : 'لم يتم اختيار مسار بعد')}</strong>
        <small>${state.dailyBackupsError ? '<button type="button" class="text-action" data-retry-backups>إعادة المحاولة</button>' : (mirror?.lastMirrorAt ? `آخر مزامنة: ${formatDateTime(mirror.lastMirrorAt)}` : 'اختر فلاشة USB أو قرص آخر أو مجلد OneDrive / Google Drive بالأسفل.')}</small>
      </article>

      <article class="compact-kpi-card">
        <div class="compact-kpi-top">
          <span>درع الاستعادة السريعة</span>
          <span class="kpi-tag kpi-tag-teal">نشط</span>
        </div>
        <strong class="compact-kpi-value">نسخة أمان فورية</strong>
        <small>قبل استعادة أي نسخة يومية أو مشفرة، يحفظ النظام نسخة أمان تلقائية من وضعك الحالي أولاً.</small>
      </article>

      <article class="compact-kpi-card ${state.license?.status === 'ACTIVE' ? 'compact-kpi-positive' : 'compact-kpi-negative'}">
        <div class="compact-kpi-top">
          <span>الاشتراك والترخيص</span>
          <span class="kpi-tag ${state.license?.status === 'ACTIVE' ? 'kpi-tag-green' : 'kpi-tag-red'}">${licenseStatusMeta(state.license).pillText}</span>
        </div>
        <strong class="compact-kpi-value" style="font-size:var(--fs-16);">${state.license?.expiresAt ? formatDateInTz(state.license.expiresAt, { dateStyle: 'medium' }) : 'غير مفعّل'}</strong>
        <small>${state.license?.status === 'ACTIVE' && state.license?.daysRemaining !== null ? `متبقي ${state.license.daysRemaining} يوم` : escapeHtml(licenseStatusMeta(state.license).reason)} <button type="button" class="text-action" data-page="license" style="margin-inline-start:var(--sp-4);">تفاصيل وتجديد الاشتراك</button></small>
      </article>
    </div>

    <section class="panel compact-panel">
      <div class="panel-heading">
        <div>
          <h3>النسخ الاحتياطي الخارجي التلقائي</h3>
          <p>تُشفَّر النسخ اليومية والخارجية تلقائيًا لحماية بياناتك على الفلاشة أو السحابة. لنقل البيانات لجهاز آخر، احتفظ بمفتاح الاستعادة أو نزّل نسخة بكلمة مرور.</p>
        </div>
        <span class="status-pill ${mirrorStatus === 'OK' ? 'status-complete' : 'status-low'}">${mirrorBadgeLabel}</span>
      </div>

      ${suggestions.length ? `
        <div class="backup-suggestions-wrap">
          <span class="backup-suggestions-label">مسارات متاحة مكتشفة على جهازك (اضغط للاختيار):</span>
          <div class="backup-suggestion-chips">
            ${suggestions.map((dest) => `
              <button type="button" class="pro-filter-pill ${mirror?.mirrorPath?.toLowerCase() === dest.path.toLowerCase() ? 'active' : ''}" data-pick-mirror="${escapeHtml(dest.path)}">
                ${escapeHtml(dest.label)} (${escapeHtml(dest.path)})
              </button>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <form id="backup-mirror-form" class="backup-mirror-form">
        <div class="backup-mirror-inputs">
          <label class="backup-mirror-path-label">
            <span>مسار المجلد الخارجي لحفظ النسخ التلقائية</span>
            <input id="backup-mirror-path" name="mirrorPath" dir="ltr" value="${escapeHtml(mirror?.mirrorPath ?? '')}" placeholder="مثال: E:\\RafBackups أو C:\\Users\\...\\OneDrive\\RafBackups">
          </label>
          <label class="backup-mirror-check">
            <input type="checkbox" name="autoMirror" ${(mirror?.autoMirror ?? true) ? 'checked' : ''}>
            <span>مزامنة تلقائية مع كل نسخة يومية</span>
          </label>
        </div>
        <div class="backup-mirror-actions">
          <button type="submit" class="button button-primary button-sm">حفظ المسار ومزامنة الآن</button>
          ${mirror?.mirrorPath ? `
            <button type="button" class="button button-secondary button-sm" id="sync-mirror-now-btn">مزامنة خارجية فورية</button>
            <button type="button" class="button button-secondary button-sm" id="clear-mirror-path-btn" style="color:var(--danger-ink);">إلغاء المسار الخارجي</button>
          ` : ''}
          ${state.data?.user?.role === 'OWNER' ? `
            <button type="button" class="button button-secondary button-sm" id="export-daily-key-btn">استخراج مفتاح استعادة النسخ اليومية</button>
            <button type="button" class="button button-secondary button-sm" id="set-daily-master-key-btn">تعيين / تحديث عبارة الاستعادة الرئيسية</button>
          ` : ''}
        </div>
        ${daily?.historicalKeysCount ? `<div class="empty-row" style="margin-top:var(--sp-8);">ملاحظة: يحتفظ البرنامج بـ ${daily.historicalKeysCount} مفتاح استعادة سابق لتبقى النسخ الأقدم قابلة للاستعادة.</div>` : ''}
        ${mirror?.lastMirrorError ? `<div class="empty-row" style="color:var(--danger-ink);margin-top:var(--sp-8);">${escapeHtml(mirror.lastMirrorError)}</div>` : ''}
      </form>
    </section>

    <section class="panel compact-panel">
      <div class="panel-heading"><div><h3>النسخ الاحتياطي اليومي التلقائي</h3><p>يتم إنشاء وتحديث نسخة اليوم المشفرة تلقائيًا كل ${daily?.refreshMinutes ?? 30} دقيقة وعند إغلاق الشيفت أو البرنامج، مع الاحتفاظ بآخر ${daily?.retentionDays ?? 30} يومًا والاستعادة بضغطة واحدة.</p></div><span class="status-pill status-complete">مفعّل ومشفر</span></div>
      ${state.dailyBackupsError ? renderInlineErrorState(state.dailyBackupsError, 'data-retry-backups') : (backupsList.length ? `<div class="table-scroll"><table class="compact-table"><thead><tr><th>تاريخ النسخة اليومية</th><th>اسم الملف</th><th>الحجم</th><th>آخر تحديث</th><th>الإجراءات</th></tr></thead><tbody>${backupsList.map((item) => `<tr><td><strong>${escapeHtml(item.date)}</strong></td><td><span class="sku-code">${escapeHtml(item.filename)}</span></td><td>${formatBytes(item.sizeBytes)}</td><td>${formatDateTime(item.updatedAt ?? item.createdAt)}</td><td><div class="backup-row-actions"><a class="text-action" href="/api/backups/daily/${encodeURIComponent(item.filename)}" download>تنزيل ↓</a><button type="button" class="button button-secondary button-sm" data-restore-daily="${escapeHtml(item.filename)}">استعادة</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-row">جاري تجهيز سجل النسخ اليومية التلقائية...</div>')}
    </section>

    <div class="analytics-two-col">
      <section class="panel compact-panel"><div class="panel-heading"><div><h3>تصدير نسخة احتياطية مشفرة</h3><p>نسخة خارجية مشفرة بكلمة مرور لحفظها على فلاشة أو سحابة خارجية.</p></div></div><div class="empty-row">احفظ كلمة المرور في مكان آمن؛ لا يمكن فك تشفير النسخة بدونها.</div><form id="backup-export-form" class="form-stack"><label>كلمة مرور للتشفير<input name="passphrase" type="password" minlength="12" maxlength="256" autocomplete="new-password" required></label><label>أكد كلمة المرور<input name="confirmPassphrase" type="password" minlength="12" maxlength="256" autocomplete="new-password" required></label><button class="button button-primary" type="submit">تنزيل نسخة احتياطية</button></form></section>
      <section class="panel compact-panel"><div class="panel-heading"><div><h3>استعادة نسخة مشفرة</h3><p>تستبدل بيانات المتجر الحالية بالكامل ببيانات النسخة مع الاحتفاظ بترخيص الجهاز. لاستعادة نسخة يومية من جهاز آخر، أدخل مفتاح الاستعادة في خانة كلمة المرور.</p></div></div><form id="backup-restore-form" class="form-stack"><label>ملف النسخة<input name="archive" type="file" accept=".rfbackup,application/octet-stream" required></label><label>كلمة مرور النسخة أو مفتاح النسخ اليومي<input name="passphrase" type="password" minlength="12" maxlength="256" autocomplete="current-password" required></label><label><input name="confirmReplace" type="checkbox" required> أؤكد استبدال كل بيانات المتجر الحالية بالنسخة المحددة.</label><button class="button button-danger" type="submit">استعادة النسخة</button></form></section>
    </div>

    <section class="panel compact-panel">
      <div class="panel-heading"><div><h3>خطة الأمان والطوارئ: كيف تحمي بياناتك في كل الحالات؟</h3><p>ملخص وسائل الحماية التلقائية المدمجة في النظام</p></div></div>
      <div class="safety-guide-grid">
        <div class="safety-guide-card">
          <strong>1. إذا انقطعت الكهرباء أو فصل الجهاز فجأة</strong>
          <p>تُحفظ البيانات فورًا بعد كل عملية، وعند إعادة التشغيل يفحص البرنامج سلامة الملفات ويسترجع آخر نسخة سليمة تلقائيًا.</p>
        </div>
        <div class="safety-guide-card">
          <strong>2. إذا تعطل الكمبيوتر أو تلف القرص الصلب</strong>
          <p>اربط المسار الخارجي بفلاشة أو مجلد سحابي لتصلك نسخة محدثة تلقائيًا، أو نزّل نسخة مشفرة لنقلها لأي جهاز جديد.</p>
        </div>
        <div class="safety-guide-card">
          <strong>3. إذا حُذفت بيانات أو احتجت الرجوع ليوم سابق</strong>
          <p>يحتفظ النظام بآخر 30 نسخة يومية مع زر «استعادة» فوري بجانب كل يوم، ويحفظ تلقائيًا نسخة أمان لحالتك الحالية قبل الاستعادة للرجوع إليها عند الحاجة.</p>
        </div>
      </div>
    </section>`;
}

function bindBackups() {
  if (!state.dailyBackupsKey) {
    state.dailyBackupsKey = 'loaded';
    void api('/api/backups/daily')
      .then((res) => { state.dailyBackups = res; state.dailyBackupsError = null; render(); })
      .catch((err) => { state.dailyBackupsError = err?.message || 'تعذر تحميل حالة فحص قاعدة البيانات'; render(); });
  }
  document.querySelectorAll('[data-retry-backups]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.dailyBackupsKey = null;
      state.dailyBackupsError = null;
      render();
    });
  });
  document.querySelector('#run-daily-backup-now')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const res = await api('/api/backups/daily/run-now', { method: 'POST', body: '{}' });
      state.dailyBackups = res;
      render();
      toast('تم حفظ وتحديث النسخة الاحتياطية اليومية ومزامنتها بنجاح');
    } catch (error) { toast(error.message, 'error'); btn.disabled = false; }
  });
  document.querySelectorAll('[data-pick-mirror]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.querySelector('#backup-mirror-path');
      if (input) input.value = btn.dataset.pickMirror ?? '';
    });
  });
  document.querySelector('#backup-mirror-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('[type="submit"]');
    const formData = new FormData(form);
    const mirrorPath = String(formData.get('mirrorPath') ?? '').trim();
    const autoMirror = formData.get('autoMirror') === 'on';
    submitBtn.disabled = true;
    try {
      const res = await api('/api/backups/settings', { method: 'POST', body: JSON.stringify({ mirrorPath, autoMirror }) });
      state.dailyBackups = res;
      if (state.data?.backupSafety) {
        state.data.backupSafety.mirrorPath = res.mirror?.mirrorPath ?? '';
        state.data.backupSafety.lastMirrorStatus = res.mirror?.lastMirrorStatus ?? 'UNCONFIGURED';
        state.data.backupSafety.mirrorConnected = Boolean(res.mirror?.connected);
      }
      render();
      toast(mirrorPath ? 'تم حفظ المسار الخارجي ومزامنة النسخة بنجاح' : 'تم إلغاء المسار الخارجي');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      submitBtn.disabled = false;
    }
  });
  document.querySelector('#sync-mirror-now-btn')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const res = await api('/api/backups/mirror/sync-now', { method: 'POST', body: '{}' });
      state.dailyBackups = res;
      render();
      toast('تمت مزامنة النسخة الاحتياطية إلى المسار الخارجي بنجاح');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });
  document.querySelector('#export-daily-key-btn')?.addEventListener('click', () => {
    const root = getModalRoot();
    root.innerHTML = `<div class="modal-backdrop"><section class="panel modal-card">
      <div class="modal-heading"><div><h3>مفتاح استعادة النسخ اليومية</h3><p>أدخل كلمة مرور المالك لعرض المفتاح واحفظه في مكان آمن خارج الجهاز لاستعادة نسخك اليومية على أي جهاز جديد.</p></div><button type="button" class="button button-secondary button-sm" data-close-modal>إغلاق</button></div>
      <form id="export-daily-key-form" class="form-stack">
        <label>كلمة مرور المالك الحالية<input name="currentPassword" type="password" autocomplete="current-password" required></label>
        <button type="submit" class="button button-primary">عرض مفتاح الاستعادة</button>
      </form>
      <div id="daily-key-output" style="display:none;margin-top:var(--sp-12);">
        <label>مفتاح فك تشفير النسخ اليومية الحالي<input id="daily-key-value" type="text" readonly dir="ltr" style="font-family:var(--font-mono);"></label>
        <div id="daily-prev-keys-box" style="display:none;margin-top:var(--sp-8);">
          <label>مفاتيح سابقة محفوظة (للنسخ اليومية المنشأة قبل تغيير العبارة)<textarea id="daily-prev-keys-value" rows="3" readonly dir="ltr" style="font-family:var(--font-mono);"></textarea></label>
        </div>
        <p id="daily-key-instructions" style="font-size:var(--fs-13);color:var(--muted);"></p>
        <button type="button" class="button button-secondary button-sm" id="copy-daily-key-btn">نسخ المفتاح</button>
      </div>
    </section></div>`;
    root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));
    root.querySelector('#export-daily-key-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const form = ev.currentTarget;
      const submitBtn = form.querySelector('[type="submit"]');
      const currentPassword = String(new FormData(form).get('currentPassword') ?? '');
      submitBtn.disabled = true;
      try {
        const res = await api('/api/backups/daily/key-export', { method: 'POST', body: JSON.stringify({ currentPassword }) });
        const outBox = root.querySelector('#daily-key-output');
        const keyInput = root.querySelector('#daily-key-value');
        const prevBox = root.querySelector('#daily-prev-keys-box');
        const prevInput = root.querySelector('#daily-prev-keys-value');
        const instrEl = root.querySelector('#daily-key-instructions');
        if (keyInput) keyInput.value = res.dailyBackupKey;
        const prevKeys = Array.isArray(res.previousDailyBackupKeys) ? res.previousDailyBackupKeys : [];
        if (prevBox && prevInput) {
          if (prevKeys.length> 0) {
            prevInput.value = prevKeys.join('\n');
            prevBox.style.display = 'block';
          } else {
            prevBox.style.display = 'none';
          }
        }
        if (instrEl) instrEl.textContent = res.restoreInstructions;
        if (outBox) outBox.style.display = 'block';
        form.reset();
        toast('تم التحقق وعرض مفتاح النسخ اليومي بنجاح');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        submitBtn.disabled = false;
      }
    });
    root.querySelector('#copy-daily-key-btn')?.addEventListener('click', async () => {
      const val = root.querySelector('#daily-key-value')?.value ?? '';
      if (!val) return;
      try {
        await navigator.clipboard.writeText(val);
        toast('تم نسخ المفتاح إلى الحافظة');
      } catch {
        root.querySelector('#daily-key-value')?.select();
        toast('انسخ المفتاح يدويًا من المربع أعلاه');
      }
    });
  });
  document.querySelector('#set-daily-master-key-btn')?.addEventListener('click', () => {
    const root = getModalRoot();
    root.innerHTML = `<div class="modal-backdrop"><section class="panel modal-card">
      <div class="modal-heading"><div><h3>تعيين عبارة الاستعادة الرئيسية</h3><p>اكتب عبارة استعادة (12 حرفًا على الأقل) واحفظها خارج الجهاز. تبقى النسخ الأقدم قابلة للاستعادة وتُحدّث نسخة اليوم فورًا.</p></div><button type="button" class="button button-secondary button-sm" data-close-modal>إغلاق</button></div>
      <form id="set-daily-master-key-form" class="form-stack">
        <label>كلمة مرور المالك الحالية<input name="currentPassword" type="password" autocomplete="current-password" required></label>
        <label>عبارة الاستعادة الرئيسية الجديدة (12 حرفًا على الأقل)<input name="masterPassphrase" type="password" minlength="12" maxlength="256" autocomplete="new-password" required></label>
        <label>تأكيد عبارة الاستعادة الجديدة<input name="confirmMasterPassphrase" type="password" minlength="12" maxlength="256" autocomplete="new-password" required></label>
        <button type="submit" class="button button-primary">حفظ عبارة الاستعادة وتحديث نسخة اليوم</button>
      </form>
    </section></div>`;
    root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));
    root.querySelector('#set-daily-master-key-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const form = ev.currentTarget;
      const submitBtn = form.querySelector('[type="submit"]');
      const data = Object.fromEntries(new FormData(form));
      if (String(data.masterPassphrase ?? '').trim() !== String(data.confirmMasterPassphrase ?? '').trim()) {
        toast('كلمتا عبارة الاستعادة غير متطابقتين', 'error');
        return;
      }
      submitBtn.disabled = true;
      try {
        const res = await api('/api/backups/daily/master-key', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: String(data.currentPassword ?? ''),
            masterPassphrase: String(data.masterPassphrase ?? '').trim(),
          }),
        });
        state.dailyBackups = res;
        root.innerHTML = '';
        render();
        toast('تم تحديث عبارة الاستعادة الرئيسية وحفظ نسخة اليوم بها مع الاحتفاظ بالمفاتيح السابقة');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        submitBtn.disabled = false;
      }
    });
  });
  document.querySelector('#clear-mirror-path-btn')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    const accepted = await showConfirmModal({
      title: 'إلغاء المسار الخارجي',
      message: 'هل تريد إيقاف النسخ التلقائي إلى المجلد الخارجي؟ سيستمر النسخ اليومي على هذا الجهاز فقط.',
      confirmText: 'نعم، إيقاف',
      cancelText: 'تراجع',
      danger: true,
    });
    if (!accepted) return;
    btn.disabled = true;
    try {
      const res = await api('/api/backups/settings', { method: 'POST', skipConfirm: true, body: JSON.stringify({ mirrorPath: '', autoMirror: false }) });
      state.dailyBackups = res;
      if (state.data?.backupSafety) {
        state.data.backupSafety.mirrorPath = '';
        state.data.backupSafety.lastMirrorStatus = 'UNCONFIGURED';
      }
      render();
      toast('تم إلغاء المسار الخارجي');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });
  document.querySelectorAll('[data-restore-daily]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const filename = btn.dataset.restoreDaily;
      if (!filename) return;
      const accepted = await showConfirmModal({
        title: 'استعادة نسخة يومية',
        message: `هل تريد استعادة قاعدة البيانات من النسخة (${filename})؟ سيقوم النظام تلقائيًا بحفظ نسخة أمان من وضعك الحالي قبل الاستبدال ثم إعادة التشغيل.`,
        confirmText: 'استعادة الآن',
        cancelText: 'إلغاء',
        danger: true,
      });
      if (!accepted) return;
      btn.disabled = true;
      try {
        const res = await fetch('/api/backups/daily/restore', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-RetailOS-Restore-Confirm': 'replace' },
          body: JSON.stringify({ filename }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(payload.error || 'تعذر استعادة النسخة اليومية');
        toast('تمت استعادة النسخة بنجاح، جاري إعادة تشغيل النظام...');
        setTimeout(() => window.location.reload(), 2000);
      } catch (error) {
        toast(error.message, 'error');
        btn.disabled = false;
      }
    });
  });
  document.querySelector('#backup-export-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    if (data.passphrase !== data.confirmPassphrase) { toast('\u0643\u0644\u0645\u062a\u0627 \u0627\u0644\u0645\u0631\u0648\u0631 \u063a\u064a\u0631 \u0645\u062a\u0637\u0627\u0628\u0642\u062a\u064a\u0646', 'error'); return; }
    const button = form.querySelector('[type=submit]'); button.disabled = true;
    try {
      await requireMutationConfirmation('تنزيل النسخة الاحتياطية');
      const response = await fetch('/api/backups/export', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passphrase: data.passphrase }) });
      if (!response.ok) { const result = await response.json().catch(() => ({})); throw new Error(result.error || 'تعذر تنزيل النسخة الاحتياطية. حاول مرة أخرى.'); }
      const blob = await response.blob(), url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'retailos.rfbackup'; link.click(); URL.revokeObjectURL(url); form.reset(); toast('\u062a\u0645 \u062a\u0646\u0632\u064a\u0644 \u0627\u0644\u0646\u0633\u062e\u0629 \u0627\u0644\u0645\u0634\u0641\u0631\u0629');
    } catch (error) { toast(error.message, 'error'); } finally { button.disabled = false; }
  });
  document.querySelector('#backup-restore-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const accepted = await showConfirmModal({ title: 'استبدال كامل لبيانات المتجر', message: 'سيتم استبدال جميع بيانات المتجر الحالية ببيانات النسخة المختارة، مع حفظ نسخة أمان تلقائية قبل الاستبدال. هل تريد المتابعة؟', confirmText: 'استبدال واستعادة', cancelText: 'إلغاء', danger: true });
    if (!accepted) return;
    const button = form.querySelector('[type=submit]'); button.disabled = true;
    try {
      const bytes = new TextEncoder().encode(data.passphrase); let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const encodedPassphrase = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
      const response = await fetch('/api/backups/restore', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream', 'X-Backup-Passphrase': encodedPassphrase, 'X-RetailOS-Restore-Confirm': 'replace' }, body: data.archive });
      if (!response.ok) { const result = await response.json().catch(() => ({})); throw new Error(result.error || 'تعذر استعادة النسخة الاحتياطية. تأكد من الملف وكلمة المرور وحاول مرة أخرى.'); }
      toast('\u0628\u062f\u0623\u062a \u0627\u0633\u062a\u0639\u0627\u062f\u0629 \u0627\u0644\u0646\u0633\u062e\u0629. \u0627\u0646\u062a\u0638\u0631 \u0625\u0639\u0627\u062f\u0629 \u062a\u0634\u063a\u064a\u0644 \u0627\u0644\u0646\u0638\u0627\u0645.'); form.reset();
      setTimeout(() => window.location.reload(), 2000);
    } catch (error) { toast(error.message, 'error'); } finally { button.disabled = false; }
  });
}

function computePresetRange(preset) {
  const to = localDateIso();
  if (preset === 'today') return { from: to, to };
  if (preset === '7d') return { from: shiftIsoDays(to, -6), to };
  if (preset === '30d') return { from: shiftIsoDays(to, -29), to };
  if (preset === 'month') return { from: `${to.slice(0, 7)}-01`, to };
  if (preset === 'year') return { from: `${to.slice(0, 4)}-01-01`, to };
  return { from: to, to };
}

function computeHistoryPresetRange(preset, weekStyle = 'rolling7') {
  if (preset === 'all' || !preset) return { from: '', to: '' };
  const to = localDateIso();
  if (preset === 'today') return { from: to, to };
  if (preset === 'week') {
    const dow = new Date(`${to}T12:00:00Z`).getUTCDay();
    const delta = weekStyle === 'weekMonday'
      ? -(dow === 0 ? 6 : dow - 1)
      : weekStyle === 'weekSunday'
        ? -dow
        : -7;
    return { from: shiftIsoDays(to, delta), to };
  }
  if (preset === 'month') return { from: `${to.slice(0, 7)}-01`, to };
  if (preset === 'year') return { from: `${to.slice(0, 4)}-01-01`, to };
  return { from: '', to: '' };
}

function syncPresetWithDates(explicitPreset, from, to, allowedPresets, weekStyle = 'rolling7', emptyDefault = 'all') {
  const f = String(from || '').trim();
  const t = String(to || '').trim();
  if (!f && !t) return emptyDefault;
  const getRange = (p) => (weekStyle === null ? computePresetRange(p) : computeHistoryPresetRange(p, weekStyle));
  if (explicitPreset && explicitPreset !== 'custom' && allowedPresets.includes(explicitPreset)) {
    const expected = getRange(explicitPreset);
    if (expected.from === f && expected.to === t) return explicitPreset;
  }
  for (const p of allowedPresets) {
    if (p === 'all') continue;
    const expected = getRange(p);
    if (expected.from === f && expected.to === t) return p;
  }
  return 'custom';
}

function bindTopProducts() {
  document.querySelector('#analytics-section-select')?.addEventListener('change', (event) => {
    state.analyticsSection = event.currentTarget.value;
    render();
  });
  document.querySelectorAll('[data-analytics-section]').forEach((btn) => btn.addEventListener('click', () => {
    state.analyticsSection = btn.dataset.analyticsSection;
    render();
  }));
  document.querySelectorAll('[data-analytics-range]').forEach((btn) => btn.addEventListener('click', () => {
    state.analyticsRange = btn.dataset.analyticsRange;
    const range = computePresetRange(btn.dataset.analyticsRange);
    state.analyticsFrom = range.from;
    state.analyticsTo = range.to;
    state.productStats = null;
    state.supplierStats = null;
    state.analyticsKey = null;
    render();
  }));
  document.querySelector('#analytics-filter')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const from = String(data.get('from') ?? '').trim(), to = String(data.get('to') ?? '').trim();
    if (!from || !to) { toast('يجب تحديد تاريخ البداية والنهاية معاً', 'error'); return; }
    if (from> to) { toast('تاريخ البداية لازم يكون قبل تاريخ النهاية', 'error'); return; }
    state.analyticsRange = syncPresetWithDates(null, from, to, ['7d', '30d', 'month', 'year'], null, '30d');
    state.analyticsFrom = from;
    state.analyticsTo = to;
    state.productStats = null;
    state.supplierStats = null;
    state.analyticsKey = null;
    render();
  });
  if (!state.growthForecast) void loadGrowthForecast();

  document.querySelector('#growth-view-3m')?.addEventListener('click', () => {
    state.growthViewMode = '3m';
    render();
  });
  document.querySelector('#growth-view-6m')?.addEventListener('click', () => {
    state.growthViewMode = '6m';
    render();
  });
  document.querySelector('#growth-view-year')?.addEventListener('click', () => {
    state.growthViewMode = 'year';
    render();
  });
  document.querySelector('#growth-year-select')?.addEventListener('change', async (e) => {
    state.growthSelectedYear = Number(e.target.value);
    state.growthViewMode = 'year';
    await loadGrowthForecast(state.growthSelectedYear, 1);
  });

  const growthMonthPicker = document.querySelector('#growth-month-picker');
  growthMonthPicker?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    const [y, m] = val.split('-');
    state.growthSelectedYear = Number(y);
    void loadGrowthForecast(y, m);
  });

  document.querySelectorAll('[data-chart-ym], .view-growth-month-btn').forEach((elem) => {
    elem.addEventListener('click', () => {
      const ym = elem.dataset.chartYm || elem.dataset.growthYm;
      if (!ym) return;
      const [y, m] = ym.split('-');
      state.growthSelectedYear = Number(y);
      void loadGrowthForecast(y, m);
    });
  });
  const today = localDateIso();
  state.analyticsTo ??= today;
  if (!state.analyticsFrom) { state.analyticsFrom = shiftIsoDays(today, -29); }
  const key = `${state.data.selectedStoreId}:${state.analyticsFrom}:${state.analyticsTo}`;
  if (state.analyticsKey === key) return;
  state.analyticsKey = key;
  const query = new URLSearchParams({ storeId: state.data.selectedStoreId, from: state.analyticsFrom, to: state.analyticsTo, tzOffset: String(new Date().getTimezoneOffset()) });
  const canViewPurchases = state.data.capabilities.canViewAccounting;
  void Promise.all([api(`/api/reports/top-products?${query}`), canViewPurchases ? api(`/api/reports/purchases?${query}`) : Promise.resolve(null)]).then(([products, suppliers]) => {
    state.productStats = products;
    state.supplierStats = suppliers ?? { topBySpend: null, topByInvoices: null, suppliers: [] };
    render();
  }).catch((error) => {
    state.analyticsKey = null;
    toast(error.message, 'error');
  });
}
async function showJournalLedgerModal() {
  const modal = getModalRoot();
  const currency = state.data.company.currency;
  const decimals = currencyDecimals(currency);
  let entries = [];
  let total = 0;
  let offset = 0;
  const validDateFilter = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  let from = validDateFilter(state.reportFrom || '') ? state.reportFrom : '';
  let to = validDateFilter(state.reportTo || '') ? state.reportTo : '';
  let sourceType = '';
  const sourceLabels = {
    SALE: 'فاتورة بيع',
    RETURN: 'مرتجع عميل',
    PURCHASE: 'فاتورة شراء',
    PURCHASE_PAYMENT: 'سداد تاجر',
    SUPPLIER_RETURN: 'مرتجع لتاجر',
    SUPPLIER_REFUND: 'استرداد نقدي من تاجر',
    EXPENSE: 'مصروف',
    TRANSFER: 'تحويل خزينة',
    SESSION_CLOSING: 'تسوية شيفت',
    ADJUSTMENT: 'تسوية / جرد مخزون',
  };

  const loadPage = async (append) => {
    const queryObj = { storeId: state.data.selectedStoreId, offset: String(offset), limit: '50' };
    if (from && to) { queryObj.from = from; queryObj.to = to; }
    if (sourceType) queryObj.sourceType = sourceType;
    const res = await api(`/api/journal-entries?${new URLSearchParams(queryObj).toString()}`);
    entries = append ? [...entries, ...res.payload.entries] : res.payload.entries;
    total = res.payload.total;
    draw();
  };

  const draw = () => {
    modal.innerHTML = `
      <div class="modal-backdrop">
        <section class="panel modal-card modal-wide">
          <div class="panel-heading">
            <div>
              <h3>دفتر القيود المحاسبية الكامل</h3>
              <p>عرض ${entries.length} من إجمالي ${total} قيد محاسبي مزدوج (المدين = الدائن)</p>
            </div>
            <button type="button" class="button button-secondary button-sm" data-close-modal>إغلاق</button>
          </div>
          <form id="journal-ledger-filter" class="pro-filter-row pro-filter-row-split">
            <select name="sourceType">
              <option value="" ${!sourceType ? 'selected' : ''}>كل أنواع القيود</option>
              ${Object.entries(sourceLabels).map(([k, lbl]) => `<option value="${k}" ${sourceType === k ? 'selected' : ''}>${escapeHtml(lbl)}</option>`).join('')}
            </select>
            <div class="pro-date-inputs">
              <div class="pro-input-wrap"><label>من:</label><input type="date" name="from" value="${escapeHtml(from)}"></div>
              <div class="pro-input-wrap"><label>إلى:</label><input type="date" name="to" value="${escapeHtml(to)}"></div>
              <button type="submit" class="button button-primary button-sm">تطبيق</button>
              ${from || to || sourceType ? '<button type="button" id="reset-journal-filter" class="button button-secondary button-sm">الكل</button>' : ''}
            </div>
          </form>
          ${entries.length ? `
            <div class="table-scroll analytics-scroll-box">
              <table class="compact-table">
                <thead><tr><th>التاريخ</th><th>النوع</th><th>البيان</th><th class="table-total">المدين</th><th class="table-total">الدائن</th><th>الاتزان</th></tr></thead>
                <tbody>
                  ${entries.map((entry) => `
                    <tr>
                      <td><bdi>${escapeHtml(String(entry.date).slice(0, 10))}</bdi></td>
                      <td><span class="status-pill">${escapeHtml(sourceLabels[entry.sourceType] ?? entry.sourceType)}</span></td>
                      <td>${escapeHtml(entry.description)}</td>
                      <td class="table-total"><bdi>${money({ amount: entry.debitTotal, currency, decimals })}</bdi></td>
                      <td class="table-total"><bdi>${money({ amount: entry.creditTotal, currency, decimals })}</bdi></td>
                      <td><span class="status-pill ${entry.balanced ? 'status-complete' : 'status-low'}">${entry.balanced ? 'متزن' : 'غير متزن'}</span></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
            ${entries.length < total ? `<div class="sales-history-more"><button type="button" class="button button-secondary" id="journal-ledger-more">عرض قيود أقدم (${entries.length} من ${total})</button></div>` : ''}
          ` : '<div class="empty-row">لا توجد قيود محاسبية في النطاق المحدد.</div>'}
        </section>
      </div>
    `;
    modal.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { modal.innerHTML = ''; }));
    modal.querySelector('#journal-ledger-filter')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const nextFrom = String(fd.get('from') ?? '').trim();
      const nextTo = String(fd.get('to') ?? '').trim();
      if ((nextFrom && !nextTo) || (!nextFrom && nextTo)) { toast('حدد تاريخي البداية والنهاية معاً', 'error'); return; }
      if ((nextFrom && !validDateFilter(nextFrom)) || (nextTo && !validDateFilter(nextTo))) { toast('صيغة التاريخ غير صالحة', 'error'); return; }
      const nextSourceType = String(fd.get('sourceType') ?? '').trim();
      if (nextSourceType && !Object.hasOwn(sourceLabels, nextSourceType)) { toast('نوع القيد غير صالح', 'error'); return; }
      from = nextFrom;
      to = nextTo;
      sourceType = nextSourceType;
      offset = 0;
      void loadPage(false);
    });
    modal.querySelector('#reset-journal-filter')?.addEventListener('click', () => {
      from = ''; to = ''; sourceType = ''; offset = 0;
      void loadPage(false);
    });
    modal.querySelector('#journal-ledger-more')?.addEventListener('click', () => {
      offset = entries.length;
      void loadPage(true);
    });
  };

  await loadPage(false).catch((error) => { toast(error.message, 'error'); });
}

async function showTrialBalanceModal() {
  const modal = getModalRoot();
  const currency = state.data.company.currency;
  let from = '';
  let to = '';
  let payload = null;

  const fetchTb = async () => {
    const q = new URLSearchParams({ storeId: state.data.selectedStoreId });
    if (from && to) { q.set('from', from); q.set('to', to); }
    payload = await api(`/api/reports/trial-balance?${q.toString()}`);
    draw();
  };

  const draw = () => {
    const accounts = payload?.accounts ?? [];
    const totals = payload?.totals;
    const hasRange = Boolean(payload?.from && payload?.to);
    const fmtOpening = (acc) => {
      const dr = BigInt(acc.openingDebitBalance?.amount ?? 0);
      const cr = BigInt(acc.openingCreditBalance?.amount ?? 0);
      if (dr> 0n) return `${money(acc.openingDebitBalance)} <small style="color:var(--muted);">مدين</small>`;
      if (cr> 0n) return `${money(acc.openingCreditBalance)} <small style="color:var(--muted);">دائن</small>`;
      return '—';
    };
    modal.innerHTML = `
      <div class="modal-backdrop">
        <section class="panel modal-card modal-wide">
          <div class="panel-heading">
            <div>
              <h3>ميزان المراجعة</h3>
              <p>${hasRange ? `الرصيد التراكمي حتى ${escapeHtml(payload.to)} (شاملًا أرصدة أول المدة قبل ${escapeHtml(payload.from)} + حركة الفترة المحددة).` : 'أرصدة جميع الحسابات المحاسبية ومجموع الأرصدة المدينة والدائنة للتحقق من توازن الدفاتر.'}</p>
            </div>
            <div class="table-actions-inline">
              ${totals ? `<span class="status-pill ${totals.isBalanced ? 'status-complete' : 'status-low'}">${totals.isBalanced ? 'متزن' : 'يوجد فرق'}</span>` : ''}
              <button type="button" class="button button-secondary button-sm" data-close-modal>إغلاق</button>
            </div>
          </div>
          <form id="trial-balance-filter" class="pro-filter-row pro-filter-row-split">
            <div class="pro-date-inputs">
              <div class="pro-input-wrap"><label>من:</label><input type="date" name="from" value="${from}"></div>
              <div class="pro-input-wrap"><label>إلى:</label><input type="date" name="to" value="${to}"></div>
              <button type="submit" class="button button-primary button-sm">تحديث</button>
              ${from || to ? '<button type="button" id="reset-tb-filter" class="button button-secondary button-sm">كل الفترات</button>' : ''}
            </div>
          </form>
          ${accounts.length ? `
            <div class="table-scroll analytics-scroll-box">
              <table class="compact-table">
                <thead>
                  <tr>
                    <th>اسم الحساب</th>
                    ${hasRange ? '<th class="table-total">رصيد أول المدة</th>' : ''}
                    <th class="table-total">${hasRange ? 'حركة الفترة (مدين)' : 'إجمالي مدين'}</th>
                    <th class="table-total">${hasRange ? 'حركة الفترة (دائن)' : 'إجمالي دائن'}</th>
                    <th class="table-total">الرصيد التراكمي (مدين)</th>
                    <th class="table-total">الرصيد التراكمي (دائن)</th>
                  </tr>
                </thead>
                <tbody>
                  ${accounts.map((acc) => `
                    <tr>
                      <td><strong>${escapeHtml(normalizeAccountDisplayName(acc.accountName, acc.accountCode))}</strong></td>
                      ${hasRange ? `<td class="table-total">${fmtOpening(acc)}</td>` : ''}
                      <td class="table-total"><bdi>${money(acc.debitTotal)}</bdi></td>
                      <td class="table-total"><bdi>${money(acc.creditTotal)}</bdi></td>
                      <td class="table-total">${BigInt(acc.debitBalance.amount)> 0n ? `<bdi>${money(acc.debitBalance)}</bdi>` : '—'}</td>
                      <td class="table-total">${BigInt(acc.creditBalance.amount)> 0n ? `<bdi>${money(acc.creditBalance)}</bdi>` : '—'}</td>
                    </tr>
                  `).join('')}
                </tbody>
                ${totals ? `
                  <tfoot>
                    <tr>
                      <td colspan="${hasRange ? 2 : 1}">الإجمالي العام (<bdi>${escapeHtml(currency)}</bdi>)</td>
                      <td class="table-total"><bdi>${money(totals.debitTotal)}</bdi></td>
                      <td class="table-total"><bdi>${money(totals.creditTotal)}</bdi></td>
                      <td class="table-total"><bdi>${money(totals.debitBalanceTotal)}</bdi></td>
                      <td class="table-total"><bdi>${money(totals.creditBalanceTotal)}</bdi></td>
                    </tr>
                  </tfoot>
                ` : ''}
              </table>
            </div>
          ` : renderTableSkeleton(6)}
        </section>
      </div>
    `;
    modal.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { modal.innerHTML = ''; }));
    modal.querySelector('#trial-balance-filter')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.currentTarget);
      const nextFrom = String(fd.get('from') ?? '').trim();
      const nextTo = String(fd.get('to') ?? '').trim();
      if ((nextFrom && !nextTo) || (!nextFrom && nextTo)) { toast('حدد تاريخي البداية والنهاية معاً', 'error'); return; }
      from = nextFrom;
      to = nextTo;
      void fetchTb().catch((err) => toast(err.message, 'error'));
    });
    modal.querySelector('#reset-tb-filter')?.addEventListener('click', () => {
      from = '';
      to = '';
      void fetchTb().catch((err) => toast(err.message, 'error'));
    });
  };

  await fetchTb().catch((err) => toast(err.message, 'error'));
}

function bindProfitLoss() {
  bindAccounting();
  document.querySelector('#btn-open-trial-balance')?.addEventListener('click', () => {
    void showTrialBalanceModal();
  });
  document.querySelector('#btn-open-journal-ledger')?.addEventListener('click', () => {
    void showJournalLedgerModal();
  });
  document.querySelector('#pl-section-select')?.addEventListener('change', (event) => {
    state.plSection = event.currentTarget.value;
    render();
  });
  document.querySelectorAll('[data-pl-section]').forEach((btn) => btn.addEventListener('click', () => {
    state.plSection = btn.dataset.plSection;
    render();
  }));
  document.querySelector('#btn-pl-to-financial-map')?.addEventListener('click', () => {
    state.page = 'financial-map';
    render();
  });
  const today = localDateIso();
  state.reportFrom ??= today;
  state.reportTo ??= today;
  const load = async (from, to, expenseOffset = state.reportExpenseOffset ?? state.reportOffset ?? 0, supplierOffset = state.reportSupplierOffset ?? 0) => {
    state.reportFrom = from;
    state.reportTo = to;
    state.reportOffset = expenseOffset;
    state.reportExpenseOffset = expenseOffset;
    state.reportSupplierOffset = supplierOffset;
    const key = `${state.data.selectedStoreId}:${from}:${to}:${expenseOffset}:${supplierOffset}`;
    if (state.reportKey === key) return;
    state.reportKey = key;
    try {
      const query = new URLSearchParams({
        from,
        to,
        storeId: state.data.selectedStoreId,
        tzOffset: String(new Date().getTimezoneOffset()),
        offset: String(expenseOffset),
        limit: '50',
        expenseOffset: String(expenseOffset),
        expenseLimit: '50',
        supplierOffset: String(supplierOffset),
        supplierLimit: '50',
      });
      state.report = await api(`/api/reports/profit-loss?${query}`);
      state.reportError = null;
      render();
    } catch (error) {
      state.reportKey = null;
      state.report = null;
      state.reportError = error?.message || 'تعذر تحميل تقرير الأرباح والخسائر';
      toast(error.message, 'error');
      render();
    }
  };
  document.querySelector('[data-retry-pl]')?.addEventListener('click', () => {
    state.reportError = null;
    state.reportKey = null;
    void load(state.reportFrom ?? today, state.reportTo ?? today, state.reportExpenseOffset ?? 0, state.reportSupplierOffset ?? 0);
  });
  document.querySelector('[data-retry-finmap]')?.addEventListener('click', () => {
    state.financialMapError = null;
    state.financialMapKey = null;
    void loadFinancialMap();
  });
  document.querySelector('[data-retry-growth]')?.addEventListener('click', () => {
    state.growthForecastError = null;
    state.growthForecastKey = null;
    void loadGrowthForecast();
  });
  document.querySelectorAll('[data-pl-range]').forEach((btn) => btn.addEventListener('click', () => {
    state.plRange = btn.dataset.plRange;
    const range = computePresetRange(btn.dataset.plRange);
    state.reportKey = null;
    state.reportOffset = 0;
    state.reportExpenseOffset = 0;
    state.reportSupplierOffset = 0;
    void load(range.from, range.to, 0, 0);
  }));
  document.querySelectorAll('[data-pl-page]').forEach((btn) => btn.addEventListener('click', () => {
    const offset = Number.parseInt(btn.dataset.plPage ?? '0', 10);
    state.reportKey = null;
    void load(state.reportFrom ?? today, state.reportTo ?? today, Number.isFinite(offset) && offset >= 0 ? offset : 0, state.reportSupplierOffset ?? 0);
  }));
  document.querySelectorAll('[data-pl-supplier-page]').forEach((btn) => btn.addEventListener('click', () => {
    const offset = Number.parseInt(btn.dataset.plSupplierPage ?? '0', 10);
    state.reportKey = null;
    void load(state.reportFrom ?? today, state.reportTo ?? today, state.reportExpenseOffset ?? state.reportOffset ?? 0, Number.isFinite(offset) && offset >= 0 ? offset : 0);
  }));
  document.querySelector('#profit-loss-filter')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const from = String(document.querySelector('#report-from')?.value ?? '').trim();
    const to = String(document.querySelector('#report-to')?.value ?? '').trim();
    if (!from || !to) { toast('يجب تحديد تاريخ البداية والنهاية معاً', 'error'); return; }
    if (from> to) { toast('تاريخ البداية لازم يكون قبل تاريخ النهاية', 'error'); return; }
    state.plRange = syncPresetWithDates(null, from, to, ['today', '7d', '30d', 'month', 'year'], null, 'today');
    state.reportKey = null;
    state.reportOffset = 0;
    state.reportExpenseOffset = 0;
    state.reportSupplierOffset = 0;
    void load(from, to, 0, 0);
  });
  if (!state.report || state.reportKey !== `${state.data.selectedStoreId}:${state.reportFrom}:${state.reportTo}:${state.reportExpenseOffset ?? state.reportOffset ?? 0}:${state.reportSupplierOffset ?? 0}`) void load(state.reportFrom, state.reportTo, state.reportExpenseOffset ?? state.reportOffset ?? 0, state.reportSupplierOffset ?? 0);
}

let shortcutsBound = false;

function handleShortcuts(event) {
  if (!state.user || !state.data) return;
  if (event.key === 'F2') {
    event.preventDefault();
    state.page = 'pos';
    state.query = '';
    render();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'k') {
    event.preventDefault();
    const globalSearch = document.querySelector('#global-search');
    if (globalSearch) {
      globalSearch.focus();
      globalSearch.select?.();
    }
  }
}

function bindLocalSearch() {
  document.querySelector('.local-search')?.addEventListener('input', (event) => {
    state.query = event.target.value;
    const cursor = event.target.selectionStart;
    render();
    const next = document.querySelector('.local-search');
    next?.focus(); next?.setSelectionRange(cursor, cursor);
  });
}

function openModelVariantStockModal({ mode }) {
  const products = state.data.products.filter((p) => p.itemKind === 'PRODUCT' && p.isActive && p.variants.some((v) => v.isActive && (mode === 'adjust' ? true : BigInt(v.quantity)> 0n)));
  if (!products.length) {
    toast(mode === 'adjust' ? 'لا توجد أصناف لتسوية الجرد' : 'لا توجد أصناف بها رصيد متاح في الفرع الحالي', 'error');
    return;
  }
  const decimals = currencyDecimals(state.data.company.currency);
  const otherStores = state.data.stores.filter((s) => s.id !== state.data.selectedStoreId);
  const buildVariantOptionsHtml = (product) => {
    const variants = (product?.variants ?? []).filter((v) => v.isActive && (mode === 'adjust' ? true : BigInt(v.quantity)> 0n));
    return variants.map((v) => {
      const attrLabel = Object.entries(v.attributes ?? {}).map(([k, val]) => `${product.options?.find((o) => o.key === k)?.name ?? k}: ${val}`).join(' · ') || 'النسخة الأساسية';
      return `<option value="${v.id}" data-max-qty="${v.quantity}">${escapeHtml(attrLabel)} (${escapeHtml(v.sku)}) — الرصيد الحالي: ${v.quantity} قطعة</option>`;
    }).join('');
  };
  const firstProduct = products[0];
  const modelSelectorHtml = `<label>الموديل / المنتج<select id="stock-modal-product-select">${products.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.sku)})</option>`).join('')}</select></label><label>اللون والمقاس<select name="variantId" id="stock-modal-variant-select" required>${buildVariantOptionsHtml(firstProduct)}</select></label>`;
  if (mode === 'transfer') {
    supplierModal(`<p>التحويل من الفرع الحالي: <strong>${escapeHtml(state.data.stores.find((s) => s.id === state.data.selectedStoreId)?.name ?? '')}</strong></p><label>إلى الفرع<select name="toStoreId" required>${otherStores.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}</select></label>${modelSelectorHtml}<label>الكمية المحولة<input name="quantity" type="number" min="1" step="1" value="1" required></label><input type="hidden" name="fromStoreId" value="${state.data.selectedStoreId}">`, 'transfer-form', '/api/inventory/transfer', (d) => d, 'تم تحويل المخزون بين الفروع بنجاح');
  } else if (mode === 'damage') {
    supplierModal(`<p>سيتم خصم الكمية التالفة من المخزون وتسجيلها كخسائر وتوالف.</p>${modelSelectorHtml}<label>الكمية التالفة<input name="quantity" type="number" min="1" step="1" value="1" required></label><label>سبب الإعدام / التلف<input name="reason" maxlength="300" placeholder="مثال: كسر أثناء النقل أو عيب صناعة"></label><input type="hidden" name="storeId" value="${state.data.selectedStoreId}"><input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`, 'damage-form', '/api/inventory/damage', (d) => d, 'تم تسجيل التالف بنجاح');
  } else {
    supplierModal(`<p>أدخل الرصيد الفعلي الجديد بعد الجرد لحساب الفرق وتحديث المخزون.</p>${modelSelectorHtml}<label>الرصيد الفعلي الجديد (قطعة)<input name="targetQuantity" type="number" min="0" step="1" required></label><label>تكلفة الوحدة في حالة الزيادة (${state.data.company.currency} - اختياري)<input name="unitCost" inputmode="decimal"></label><label>سبب التسوية<input name="reason" maxlength="300" placeholder="مثال: جرد دوري للفرع"></label><input type="hidden" name="storeId" value="${state.data.selectedStoreId}"><input type="hidden" name="idempotencyKey" value="${crypto.randomUUID()}">`, 'adjust-form', '/api/inventory/adjust', (d) => ({ ...d, unitCost: d.unitCost ? toMinor(d.unitCost, decimals) : undefined }), 'تمت تسوية رصيد المخزون بنجاح');
  }
  const prodSelect = document.querySelector('#stock-modal-product-select');
  const varSelect = document.querySelector('#stock-modal-variant-select');
  prodSelect?.addEventListener('change', () => {
    const selectedProduct = products.find((p) => p.id === prodSelect.value);
    if (varSelect && selectedProduct) varSelect.innerHTML = buildVariantOptionsHtml(selectedProduct);
  });
}

function showBarcodeLabelsModal({ product = null, purchase = null } = {}) {
  const modal = getModalRoot();
  const storeName = state.data.company.name || 'المتجر';
  const rowsData = [];
  if (purchase) {
    for (const item of purchase.items ?? []) {
      const matchedProduct = state.data.products.find((p) => p.variants.some((v) => v.sku === item.sku));
      const matchedVariant = matchedProduct?.variants.find((v) => v.sku === item.sku);
      const attrLabel = matchedVariant
        ? Object.entries(matchedVariant.attributes ?? {}).map(([k, val]) => `${matchedProduct.options?.find((o) => o.key === k)?.name ?? k}: ${val}`).join(' · ')
        : '';
      const code = matchedVariant?.barcode || matchedVariant?.sku || item.sku;
      const retailPriceText = matchedVariant ? money(matchedVariant.price) : '';
      rowsData.push({
        id: item.id,
        modelName: matchedProduct?.name || item.productName,
        modelSku: matchedProduct?.sku || item.sku,
        subLabel: attrLabel || 'النسخة الأساسية',
        sku: item.sku,
        barcode: code,
        priceText: retailPriceText,
        defaultCopies: Math.max(0, Number(item.quantity) || 1),
        stockQty: matchedVariant?.quantity ?? item.quantity,
      });
    }
  } else if (product) {
    const activeVariants = (product.variants ?? []).filter((v) => v.isActive);
    activeVariants.forEach((v, idx) => {
      const attrLabel = Object.entries(v.attributes ?? {}).map(([k, val]) => `${product.options?.find((o) => o.key === k)?.name ?? k}: ${val}`).join(' · ') || 'النسخة الأساسية';
      const code = v.barcode || v.sku || generateEan13Barcode(v.sku, idx + 1);
      rowsData.push({
        id: v.id,
        modelName: product.name,
        modelSku: product.sku,
        subLabel: attrLabel,
        sku: v.sku,
        barcode: code,
        priceText: money(v.price),
        defaultCopies: Number(v.quantity)> 0 ? Number(v.quantity) : 1,
        stockQty: v.quantity,
      });
    });
  }
  const title = purchase
    ? `طباعة استيكرات باركود فاتورة الشراء (${purchase.invoiceNumber || purchase.id.slice(0, 8)})`
    : `طباعة استيكرات باركود العلب — ${product?.name ?? ''}`;
  modal.innerHTML = `<div class="modal-backdrop"><section class="modal-card product-variants-modal barcode-print-modal" role="dialog" aria-modal="true"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">نظام الباركود واستيكرات العلب الحرارية</span><h2>${escapeHtml(title)}</h2></div><button type="button" class="modal-close" data-close-barcode-modal>×</button></div><div class="matrix-quick-toolbar"><span>حدد عدد الاستيكرات المطلوب طباعتها لكل لون ومقاس:</span><div class="matrix-quick-actions"><button type="button" class="date-preset-chip" data-label-preset="one">استيكر واحد لكل مقاس (1)</button><button type="button" class="date-preset-chip" data-label-preset="stock">بعدد الرصيد/الفاتورة الفعلي</button><button type="button" class="date-preset-chip" data-label-preset="zero">تصفير الكل</button></div></div><div class="table-scroll" style="max-height:220px"><table class="variant-matrix-table compact-table"><thead><tr><th>الموديل</th><th>اللون والمقاس</th><th>الكود</th><th>الباركود</th><th>السعر</th><th>عدد الاستيكرات</th></tr></thead><tbody>${rowsData.map((r, idx) => `<tr data-label-row="${idx}"><td><strong>${escapeHtml(r.modelName)}</strong></td><td>${escapeHtml(r.subLabel)}</td><td><span class="sku-code">${escapeHtml(r.sku)}</span></td><td><span class="sku-code">${escapeHtml(r.barcode)}</span></td><td>${escapeHtml(r.priceText)}</td><td><input type="number" min="0" max="200" step="1" data-label-copies="${idx}" value="${r.defaultCopies}" style="width:82px;text-align:center;font-weight:var(--fw-semibold)"></td></tr>`).join('')}</tbody></table></div><div class="barcode-preview-header"><strong>معاينة ملصقات الباركود الجاهزة للطباعة</strong><small id="barcode-total-count"></small></div><div id="barcode-sheet-preview" class="barcode-labels-sheet"></div><div class="modal-actions"><button type="button" class="button button-secondary" data-close-barcode-modal>إغلاق</button><button type="button" class="button button-primary" id="print-barcode-sheet-btn">طباعة الاستيكرات الآن</button></div></section></div>`;
  modal.querySelectorAll('[data-close-barcode-modal]').forEach((b) => b.addEventListener('click', () => { modal.innerHTML = ''; }));
  const sheet = modal.querySelector('#barcode-sheet-preview');
  const countEl = modal.querySelector('#barcode-total-count');
  const renderLabelsPreview = () => {
    const cards = [];
    modal.querySelectorAll('[data-label-copies]').forEach((input) => {
      const idx = Number(input.dataset.labelCopies);
      const copies = Math.min(200, Math.max(0, Math.floor(Number(input.value) || 0)));
      const item = rowsData[idx];
      if (!item || copies <= 0) return;
      const svg = renderBarcodeSvg(item.barcode);
      for (let c = 0; c < copies; c += 1) {
        cards.push(`<article class="barcode-sticker-card"><div class="sticker-top"><span>${escapeHtml(storeName)}</span><strong>${escapeHtml(item.priceText)}</strong></div><div class="sticker-model">${escapeHtml(item.modelName)}</div><div class="sticker-variant">${escapeHtml(item.subLabel)}</div><div class="sticker-bars">${svg}</div><div class="sticker-code"><span>${escapeHtml(item.sku)}</span><small>${escapeHtml(item.barcode)}</small></div></article>`);
      }
    });
    countEl.textContent = `إجمالي الملصقات: ${cards.length} استيكر`;
    sheet.innerHTML = cards.length ? cards.join('') : '<div class="empty-row">حدد عدد استيكرات أكبر من صفر لمعاينة الطباعة.</div>';
  };
  modal.querySelectorAll('[data-label-copies]').forEach((input) => input.addEventListener('input', renderLabelsPreview));
  modal.querySelectorAll('[data-label-preset]').forEach((btn) => btn.addEventListener('click', () => {
    const preset = btn.dataset.labelPreset;
    modal.querySelectorAll('[data-label-copies]').forEach((input) => {
      const idx = Number(input.dataset.labelCopies);
      const item = rowsData[idx];
      if (preset === 'one') input.value = '1';
      else if (preset === 'stock') input.value = String(Math.max(0, Number(purchase ? item.defaultCopies : item.stockQty) || 0));
      else input.value = '0';
    });
    renderLabelsPreview();
  }));
  modal.querySelector('#print-barcode-sheet-btn')?.addEventListener('click', () => window.print());
  renderLabelsPreview();
}

function bindStoreStockActions() {
  document.querySelector('#transfer-stock-btn')?.addEventListener('click', () => openModelVariantStockModal({ mode: 'transfer' }));
  document.querySelector('#record-damage-btn')?.addEventListener('click', () => openModelVariantStockModal({ mode: 'damage' }));
  document.querySelector('#adjust-stock-btn')?.addEventListener('click', () => openModelVariantStockModal({ mode: 'adjust' }));
}

function showProductEditModal(product) {
  const modal = getModalRoot();
  const currency = state.data.company.currency;
  const quickColors = ['أسود', 'أبيض', 'كحلي', 'بيج', 'رمادي', 'بني', 'هافان', 'زيتي', 'جملي', 'نبيتي'];
  const quickSizes = ['36, 37, 38, 39, 40, 41', '40, 41, 42, 43, 44, 45', '41, 42, 43, 44, 45, 46', 'S, M, L, XL, XXL'];
  const categoryChoices = state.data.categories.map((category) => `<option value="${category.id}" ${category.id === product.categoryId ? 'selected' : ''}>${escapeHtml(category.name)}</option>`).join('');
  const activeExisting = product.variants.filter((variant) => variant.isActive);
  const defaultPrice = activeExisting[0] ? decimalPrice(activeExisting[0].price) : '0';
  const defaultReorder = activeExisting[0]?.reorderPoint ?? '3';
  const actualWac = computeProductActualWac(activeExisting);
  const initialOptions = (product.options?.length ? product.options : []).map((opt) => ({ key: opt.key, name: opt.name, values: [...(opt.values ?? [])] }));

  modal.innerHTML = `<div class="modal-backdrop"><section class="modal-card product-variants-modal" role="dialog" aria-modal="true" aria-labelledby="product-edit-title" style="margin:var(--sp-20) auto;max-width:calc(100vw - 32px);"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">الكتالوج الموحد — توسيع وتعديل الموديل</span><h2 id="product-edit-title">تعديل الموديل: ${escapeHtml(product.name)} (${escapeHtml(product.sku)})</h2></div><button type="button" class="modal-close" data-close-modal>×</button></div><form id="product-edit-form" class="form-stack modal-form"><div class="form-grid"><label>اسم الموديل / المنتج<input name="name" required minlength="2" maxlength="120" value="${escapeHtml(product.name)}"></label><label>كود الموديل الأساسي<input name="sku" required maxlength="64" value="${escapeHtml(product.sku)}"></label></div><div class="form-grid"><label>الفئة<select name="categoryId"><option value="">بدون فئة</option>${categoryChoices}</select></label><label>الماركة / المصنع<input name="brand" maxlength="100" value="${escapeHtml(product.brand ?? '')}"></label></div><div class="form-grid" style="background:var(--surface-soft);padding:var(--sp-12);border-radius:var(--r-card);border:1px solid var(--line);margin:var(--sp-4) 0;"><label style="font-weight:var(--fw-semibold);">سعر البيع الجديد للموديل (${currency})<input name="baseRetailPrice" id="edit-modal-base-price" inputmode="decimal" value="${escapeHtml(defaultPrice)}" placeholder="مثال: 350.00" style="font-weight:var(--fw-semibold);font-size:var(--fs-14);color:var(--purple);"><small style="color:var(--muted);font-size:var(--fs-12);">تحديث وتعديل سعر البيع وتطبيقه على كافة المقاسات والألوان${actualWac && BigInt(actualWac.amount)> 0n ? ` · <strong style="color:var(--ink);">التكلفة الفعلية الحالية (سعر الجملة): ${money(actualWac)}</strong>` : ''}</small></label><div style="display:flex;align-items:flex-end;"><button type="button" class="button button-secondary" id="apply-price-to-all-variants" style="height:42px;width:100%;font-weight:var(--fw-semibold);">تطبيق هذا السعر على كل المقاسات</button></div></div><label>وصف الموديل<input name="description" maxlength="2000" value="${escapeHtml(product.description ?? '')}"></label>${renderProductImagePicker(product.imagePath ?? '')}
  ${initialOptions.length ? `<div class="variant-options-section"><div><strong>إضافة ألوان أو مقاسات جديدة لهذا الموديل:</strong></div><div class="model-presets-bar"><span class="preset-label">+ لون جديد:</span>${quickColors.map((c) => `<button type="button" class="color-quick-chip" data-edit-add-color="${c}">+ ${c}</button>`).join('')}</div><div class="model-presets-bar"><span class="preset-label">+ مقاسات سريعة:</span>${quickSizes.map((s) => `<button type="button" class="date-preset-chip" data-edit-add-sizes="${s}">+ (${s})</button>`).join('')}</div><div id="edit-option-rows" class="form-stack">${initialOptions.map((opt) => `<div class="variant-option-row" data-edit-option-key="${escapeHtml(opt.key)}"><input data-edit-option-name value="${escapeHtml(opt.name)}" readonly><input data-edit-option-values value="${escapeHtml(opt.values.join(', '))}" placeholder="القيم مفصولة بفواصل"></div>`).join('')}</div></div>` : ''}
  <div class="matrix-quick-toolbar"><span>التركيبات الحالية والجديدة للموديل (<strong>${activeExisting.length}</strong> تركيبة مسجلة)</span><div class="matrix-quick-actions"><button type="button" class="date-preset-chip" id="edit-generate-barcodes">توليد باركود تلقائي للكل</button><button type="button" class="date-preset-chip" id="edit-open-print-labels">طباعة استيكرات الباركود</button></div></div>
  <div class="table-scroll"><table class="variant-matrix-table"><thead><tr><th>متاحة</th><th>اللون والمقاس</th><th>الكود</th><th>الباركود</th><th>السعر (${currency})</th><th>حد الطلب</th></tr></thead><tbody id="edit-existing-tbody">${activeExisting.map((variant) => `<tr data-variant-id="${variant.id}" data-variant-qty="${escapeHtml(variant.quantity ?? '0')}" data-variant-attrs="${escapeHtml(JSON.stringify(variant.attributes ?? {}))}"><td><input data-edit-active type="checkbox" checked aria-label="إبقاء التركيبة متاحة"></td><td><strong>${escapeHtml(formatVariantAttributes(product, variant.attributes, product.name))}</strong></td><td><input data-edit-sku maxlength="64" required value="${escapeHtml(variant.sku)}"></td><td><input data-edit-barcode maxlength="64" value="${escapeHtml(variant.barcode ?? '')}" placeholder="باركود العلبة"></td><td><input data-edit-price inputmode="decimal" required value="${escapeHtml(decimalPrice(variant.price))}"></td><td><input data-edit-reorder type="number" min="0" step="1" required value="${escapeHtml(variant.reorderPoint)}"></td></tr>`).join('')}</tbody><tbody id="edit-generated-tbody"></tbody></table></div><div id="new-variant-rows" class="form-stack"></div>${product.options?.length ? '<button type="button" class="button button-secondary button-sm" id="add-edit-variant">+ إضافة تركيبة يدويًا</button>' : ''}<div class="modal-actions"><button type="button" class="button button-secondary" data-close-modal>إلغاء</button><button type="submit" class="button button-primary">حفظ التعديلات</button></div></form></section></div>`;
  modal.querySelectorAll('[data-close-modal]').forEach((button) => button.addEventListener('click', () => { modal.innerHTML = ''; }));
  const generatedTbody = modal.querySelector('#edit-generated-tbody');
  const existingTbody = modal.querySelector('#edit-existing-tbody');
  const editOptionRows = modal.querySelector('#edit-option-rows');

  const readEditedOptions = () => (editOptionRows ? [...editOptionRows.querySelectorAll('[data-edit-option-key]')].map((row) => {
    const key = row.dataset.editOptionKey;
    const name = row.querySelector('[data-edit-option-name]').value.trim();
    const values = [];
    for (const v of row.querySelector('[data-edit-option-values]').value.split(/[,،]/).map((item) => item.trim()).filter(Boolean)) {
      if (!values.includes(v)) values.push(v);
    }
    return { key, name, values };
  }) : []);

  const comboKeyFor = (attrs, options) => JSON.stringify(Object.fromEntries(options.map((o) => [o.key, (attrs ?? {})[o.key]])));
  const inactiveByCombo = new Map();
  for (const variant of product.variants) {
    if (!variant.isActive && initialOptions.length) {
      inactiveByCombo.set(comboKeyFor(variant.attributes, initialOptions), variant);
    }
  }

  existingTbody?.querySelectorAll('[data-edit-active]').forEach((cb) => cb.addEventListener('change', () => {
    const tr = cb.closest('tr');
    if (tr) delete tr.dataset.autoUncheckedByOption;
  }));

  const syncExpandedVariants = () => {
    if (!editOptionRows) return;
    const baseSku = modal.querySelector('[name="sku"]').value.trim() || product.sku;
    const updatedOptions = readEditedOptions();
    const typedSetByKey = new Map(updatedOptions.map((o) => [o.key, new Set(o.values)]));

    existingTbody?.querySelectorAll('[data-variant-id]').forEach((tr) => {
      const attrs = JSON.parse(tr.dataset.variantAttrs || '{}');
      const qty = BigInt(tr.dataset.variantQty || '0');
      const cb = tr.querySelector('[data-edit-active]');
      if (!cb) return;
      const matchesTyped = updatedOptions.every((o) => typedSetByKey.get(o.key)?.has(String(attrs[o.key] ?? '')));
      if (!matchesTyped && cb.checked && qty === 0n) {
        cb.checked = false;
        tr.dataset.autoUncheckedByOption = '1';
      } else if (matchesTyped && !cb.checked && tr.dataset.autoUncheckedByOption === '1') {
        cb.checked = true;
        delete tr.dataset.autoUncheckedByOption;
      }
    });

    const existingKeys = new Set(activeExisting.map((v) => comboKeyFor(v.attributes, updatedOptions)));
    const usedSkus = new Set([...modal.querySelectorAll('[data-edit-sku]')].map((el) => el.value.trim().toLowerCase()));
    const usedBarcodes = new Set([...modal.querySelectorAll('[data-edit-barcode]')].map((el) => el.value.trim()).filter(Boolean));
    const savedNew = new Map([...generatedTbody.querySelectorAll('[data-new-combo-key]')].map((tr) => [tr.dataset.newComboKey, {
      enabled: tr.querySelector('[data-new-combo-enabled]').checked,
      sku: tr.querySelector('[data-new-combo-sku]').value,
      barcode: tr.querySelector('[data-new-combo-barcode]').value,
      price: tr.querySelector('[data-new-combo-price]').value,
      reorder: tr.querySelector('[data-new-combo-reorder]').value,
    }]));
    const combos = [];
    const expand = (pos, attrs) => {
      if (pos === updatedOptions.length) { combos.push(attrs); return; }
      const opt = updatedOptions[pos];
      for (const val of opt.values) expand(pos + 1, { ...attrs, [opt.key]: val });
    };
    if (updatedOptions.length && updatedOptions.every((o) => o.values.length> 0)) expand(0, {});
    const newCombos = combos.filter((attrs) => !existingKeys.has(JSON.stringify(attrs)));
    generatedTbody.innerHTML = newCombos.map((attrs, idx) => {
      const comboKey = JSON.stringify(attrs);
      const prev = savedNew.get(comboKey);
      const archived = inactiveByCombo.get(comboKey);
      const label = Object.entries(attrs).map(([k, val]) => `${updatedOptions.find((o) => o.key === k)?.name ?? k}: ${val}`).join(' · ');
      const sku = prev?.sku || archived?.sku || buildSemanticVariantSku(baseSku, attrs, activeExisting.length + idx, usedSkus);
      usedSkus.add(sku.toLowerCase());
      const barcode = prev?.barcode ?? archived?.barcode ?? generateEan13Barcode(sku, activeExisting.length + idx + 1, usedBarcodes);
      const priceVal = prev?.price ?? (archived ? decimalPrice(archived.price) : defaultPrice);
      const reorderVal = prev?.reorder ?? archived?.reorderPoint ?? defaultReorder;
      return `<tr class="new-expanded-variant-row" data-new-combo-key="${escapeHtml(comboKey)}" ${archived ? `data-reactivate-id="${escapeHtml(archived.id)}"` : ''}><td><input data-new-combo-enabled type="checkbox" ${prev?.enabled === false ? '' : 'checked'}></td><td><span class="kpi-tag kpi-tag-teal">${archived ? 'إعادة تفعيل' : 'جديد'}</span> <strong>${escapeHtml(label)}</strong></td><td><input data-new-combo-sku maxlength="64" required value="${escapeHtml(sku)}"></td><td><input data-new-combo-barcode maxlength="64" value="${escapeHtml(barcode)}"></td><td><input data-new-combo-price inputmode="decimal" required value="${escapeHtml(priceVal)}"></td><td><input data-new-combo-reorder type="number" min="0" step="1" required value="${escapeHtml(reorderVal)}"></td></tr>`;
    }).join('');
  };

  editOptionRows?.addEventListener('input', syncExpandedVariants);
  editOptionRows?.addEventListener('change', syncExpandedVariants);
  modal.querySelectorAll('[data-edit-add-color]').forEach((btn) => btn.addEventListener('click', () => {
    if (!editOptionRows) return;
    const color = btn.dataset.editAddColor;
    const targetRow = [...editOptionRows.querySelectorAll('[data-edit-option-key]')].find((r) => COLOR_OPTION_NAMES.has(r.querySelector('[data-edit-option-name]').value.trim().toLowerCase())) ?? editOptionRows.firstElementChild;
    if (!targetRow) return;
    const input = targetRow.querySelector('[data-edit-option-values]');
    const vals = input.value.split(/[,،]/).map((v) => v.trim()).filter(Boolean);
    if (!vals.includes(color)) vals.push(color);
    input.value = vals.join(', ');
    syncExpandedVariants();
  }));
  modal.querySelectorAll('[data-edit-add-sizes]').forEach((btn) => btn.addEventListener('click', () => {
    if (!editOptionRows) return;
    const sizesToAdd = btn.dataset.editAddSizes.split(/[,،]/).map((v) => v.trim()).filter(Boolean);
    const targetRow = [...editOptionRows.querySelectorAll('[data-edit-option-key]')].find((r) => SIZE_OPTION_NAMES.has(r.querySelector('[data-edit-option-name]').value.trim().toLowerCase())) ?? editOptionRows.lastElementChild;
    if (!targetRow) return;
    const input = targetRow.querySelector('[data-edit-option-values]');
    const vals = input.value.split(/[,،]/).map((v) => v.trim()).filter(Boolean);
    for (const s of sizesToAdd) if (!vals.includes(s)) vals.push(s);
    input.value = vals.join(', ');
    syncExpandedVariants();
  }));
  modal.querySelector('#edit-generate-barcodes')?.addEventListener('click', () => {
    const usedBarcodes = new Set();
    modal.querySelectorAll('[data-edit-barcode], [data-new-combo-barcode]').forEach((el) => { if (el.value.trim()) usedBarcodes.add(el.value.trim()); });
    let seq = 1;
    modal.querySelectorAll('[data-edit-barcode]').forEach((el) => {
      if (!el.value.trim()) {
        const sku = el.closest('tr')?.querySelector('[data-edit-sku]')?.value || product.sku;
        el.value = generateEan13Barcode(sku, seq++, usedBarcodes);
      }
    });
    modal.querySelectorAll('[data-new-combo-barcode]').forEach((el) => {
      if (!el.value.trim()) {
        const sku = el.closest('tr')?.querySelector('[data-new-combo-sku]')?.value || product.sku;
        el.value = generateEan13Barcode(sku, seq++, usedBarcodes);
      }
    });
    toast('تم توليد أرقام باركود فريدة لجميع المقاسات والألوان');
  });

  const newVariantRows = modal.querySelector('#new-variant-rows');
  modal.querySelector('#add-edit-variant')?.addEventListener('click', () => {
    const row = document.createElement('div'); row.className = 'form-grid edit-new-variant';
    const currentOptions = editOptionRows ? [...editOptionRows.querySelectorAll('[data-edit-option-key]')].map((r) => ({ key: r.dataset.editOptionKey, name: r.querySelector('[data-edit-option-name]').value.trim(), values: r.querySelector('[data-edit-option-values]').value.split(/[,،]/).map((v) => v.trim()).filter(Boolean) })) : (product.options ?? []);
    const selectors = currentOptions.map((option) => `<label>${escapeHtml(option.name)}<select data-new-attribute="${escapeHtml(option.key)}">${option.values.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('')}</select></label>`).join('');
    row.innerHTML = `${selectors}<label>كود النسخة<input data-new-sku required maxlength="64"></label><label>السعر (${currency})<input data-new-price inputmode="decimal" required value="${escapeHtml(defaultPrice)}"></label><label>حد الطلب<input data-new-reorder type="number" min="0" value="${escapeHtml(defaultReorder)}" required></label><button type="button" class="text-action" data-remove-new>حذف</button>`;
    row.querySelector('[data-remove-new]').addEventListener('click', () => row.remove()); newVariantRows.append(row);
  });
  const editFormEl = modal.querySelector('#product-edit-form');
  bindProductImagePicker(editFormEl);
  const basePriceInput = modal.querySelector('#edit-modal-base-price');
  editFormEl?.addEventListener('input', (ev) => {
    if (ev.target instanceof Element && ev.target.matches('[data-edit-price], [data-new-combo-price], [data-new-price]')) {
      ev.target.dataset.priceEdited = '1';
    }
  });
  const syncBasePriceInputs = () => {
    const val = basePriceInput?.value.trim();
    if (!val || Number.isNaN(Number(val)) || Number(val) < 0) return;
    modal.querySelectorAll('[data-edit-price], [data-new-combo-price], [data-new-price]').forEach((input) => {
      if (input.dataset.priceEdited !== '1') input.value = val;
    });
  };
  basePriceInput?.addEventListener('input', syncBasePriceInputs);
  basePriceInput?.addEventListener('change', syncBasePriceInputs);
  modal.querySelector('#apply-price-to-all-variants')?.addEventListener('click', () => {
    const val = basePriceInput?.value.trim();
    if (!val || Number.isNaN(Number(val)) || Number(val) < 0) {
      toast('أدخل سعرًا صحيحًا أولاً', 'error');
      return;
    }
    modal.querySelectorAll('[data-edit-price], [data-new-combo-price], [data-new-price]').forEach((input) => {
      delete input.dataset.priceEdited;
      input.value = val;
    });
    toast(`تم تطبيق السعر (${val} ${currency}) على كافة المقاسات`);
  });
  editFormEl.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      const data = new FormData(form);
      const variants = [...form.querySelectorAll('[data-variant-id]')].filter((row) => row.querySelector('[data-edit-active]').checked).map((row) => ({
        id: row.dataset.variantId,
        sku: row.querySelector('[data-edit-sku]').value.trim(),
        barcode: row.querySelector('[data-edit-barcode]')?.value.trim() || null,
        attributes: product.variants.find((item) => item.id === row.dataset.variantId)?.attributes ?? {},
        retailPrice: toMinor(row.querySelector('[data-edit-price]').value, currencyDecimals(currency)),
        reorderPoint: row.querySelector('[data-edit-reorder]').value,
      }));
      for (const row of generatedTbody?.querySelectorAll('[data-new-combo-key]') ?? []) {
        if (!row.querySelector('[data-new-combo-enabled]')?.checked) continue;
        variants.push({
          ...(row.dataset.reactivateId ? { id: row.dataset.reactivateId } : {}),
          sku: row.querySelector('[data-new-combo-sku]').value.trim(),
          barcode: row.querySelector('[data-new-combo-barcode]')?.value.trim() || null,
          attributes: JSON.parse(row.dataset.newComboKey),
          retailPrice: toMinor(row.querySelector('[data-new-combo-price]').value, currencyDecimals(currency)),
          reorderPoint: row.querySelector('[data-new-combo-reorder]').value,
        });
      }
      for (const row of newVariantRows?.querySelectorAll('.edit-new-variant') ?? []) variants.push({ sku: row.querySelector('[data-new-sku]').value.trim(), attributes: Object.fromEntries([...row.querySelectorAll('[data-new-attribute]')].map((select) => [select.dataset.newAttribute, select.value])), retailPrice: toMinor(row.querySelector('[data-new-price]').value, currencyDecimals(currency)), reorderPoint: row.querySelector('[data-new-reorder]').value });
      const updatedOptions = editOptionRows ? readEditedOptions().map((opt) => {
        if (!opt.values.length) throw new Error(`يرجى كتابة قيمة واحدة على الأقل في "${opt.name}"`);
        for (const variant of variants) {
          const val = String((variant.attributes ?? {})[opt.key] ?? '').trim();
          if (val && !opt.values.includes(val)) opt.values.push(val);
        }
        return opt;
      }) : (product.options ?? []);
      await api(`/api/products/${encodeURIComponent(product.id)}`, { method: 'PATCH', body: JSON.stringify({ name: data.get('name'), sku: data.get('sku'), categoryId: data.get('categoryId') || null, description: data.get('description') || null, brand: data.get('brand') || null, imagePath: data.get('imagePath') || null, options: updatedOptions, variants }) });
      state.report = null;
      state.reportKey = null;
      state.productStats = null;
      state.supplierStats = null;
      state.analyticsKey = null;
      state.salesHistory = null;
      await loadData(state.data.selectedStoreId);
      modal.innerHTML = '';
      render();
      toast('تم حفظ تعديلات الموديل بنجاح');
    } catch (error) { toast(error.message, 'error'); submit.disabled = false; }
  });
}

function showCategoryModal(onCreated = null) {
  const root = getModalRoot();
  const overlay = document.createElement('div');
  overlay.className = 'modal-backdrop category-modal-overlay';
  const renderCategoriesList = () => {
    const cats = state.data.categories ?? [];
    if (!cats.length) return '';
    return `<div style="margin-top:var(--sp-12);padding-top:var(--sp-12);border-top:1px solid var(--line);display:grid;gap:var(--sp-8);"><strong style="font-size:var(--fs-13);">الفئات الحالية (يمكنك تعديل أي اسم):</strong><div style="display:grid;gap:var(--sp-4);max-height:220px;overflow-y:auto;">${cats.map((c) => `<div style="display:flex;gap:var(--sp-4);align-items:center;" data-edit-cat-row="${c.id}"><input data-edit-cat-input="${c.id}" value="${escapeHtml(c.name)}" minlength="2" maxlength="100" style="flex:1;"><button type="button" class="button button-secondary button-sm" data-save-cat="${c.id}">حفظ التعديل</button></div>`).join('')}</div></div>`;
  };
  overlay.innerHTML = `<section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="category-modal-title"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">الفئات</span><h2 id="category-modal-title">إضافة وتعديل الفئات</h2></div><button type="button" class="modal-close" data-close-category>×</button></div><form id="category-form" class="form-stack modal-form"><label>اسم الفئة الجديدة<input name="name" required minlength="2" maxlength="100" autofocus></label><div class="modal-actions"><button type="button" class="button button-secondary" data-close-category>إغلاق</button><button type="submit" class="button button-primary">إضافة الفئة</button></div></form><div id="category-existing-list">${renderCategoriesList()}</div></section>`;
  root.append(overlay);
  const close = () => overlay.remove();
  const refreshCategorySelects = (selectId = null) => {
    const optionsMarkup = `<option value="">بدون فئة</option>${(state.data.categories ?? []).map((category) => `<option value="${category.id}">${escapeHtml(category.name)}</option>`).join('')}`;
    const productSelect = document.querySelector('#product-form select[name="categoryId"]');
    if (productSelect) {
      const prev = selectId || productSelect.value;
      productSelect.innerHTML = optionsMarkup;
      productSelect.value = prev;
    }
    document.querySelectorAll('#purchase-form select[data-inline-category-select]').forEach((sel) => {
      const prev = sel.value;
      sel.innerHTML = optionsMarkup;
      sel.value = prev;
    });
  };
  overlay.querySelectorAll('[data-close-category]').forEach((button) => button.addEventListener('click', close));
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelector('#category-existing-list')?.addEventListener('click', async (event) => {
    const saveBtn = event.target.closest('[data-save-cat]');
    if (!saveBtn) return;
    const catId = saveBtn.dataset.saveCat;
    const input = overlay.querySelector(`[data-edit-cat-input="${catId}"]`);
    const nextName = String(input?.value ?? '').trim();
    if (nextName.length < 2) { toast('اسم الفئة يجب أن يكون حرفين على الأقل', 'error'); return; }
    saveBtn.disabled = true;
    try {
      await api(`/api/categories/${encodeURIComponent(catId)}`, { method: 'PATCH', body: JSON.stringify({ name: nextName }) });
      await loadData(state.data.selectedStoreId);
      refreshCategorySelects();
      toast('تم تعديل اسم الفئة بنجاح');
    } catch (error) { toast(error.message, 'error'); } finally { saveBtn.disabled = false; }
  });
  overlay.querySelector('#category-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      const name = new FormData(form).get('name');
      const result = await api('/api/categories', { method: 'POST', body: JSON.stringify({ name }) });
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      refreshCategorySelects(result.id);
      if (typeof onCreated === 'function') onCreated(result);
      close();
      toast('تمت إضافة الفئة');
    } catch (error) { toast(error.message, 'error'); submit.disabled = false; }
  });
}

function bindInventory() {
  bindLocalSearch();
  bindStoreStockActions();
  document.querySelector('#opening-inventory-import-btn')?.addEventListener('click', () => {
    showOpeningInventoryModal();
  });
  document.querySelectorAll('.inventory-product-details').forEach((button) => button.addEventListener('click', () => {
    const product = state.data.products.find((item) => item.id === button.dataset.productId);
    if (product) showInventoryProductDetails(product);
  }));
}

function showOpeningInventoryModal() {
  const modal = getModalRoot();
  const today = localDateIso();
  const readFileAsBase64 = async (file) => {
    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  };

  modal.innerHTML = `<div class="modal-backdrop"><section class="modal-card product-variants-modal" role="dialog" aria-modal="true" aria-labelledby="opening-inv-modal-title"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">استيراد بضاعة أول المدة</span><h2 id="opening-inv-modal-title">إضافة المخزن الافتتاحي من شيت إكسيل</h2><p>ارفع ملف إكسيل يحتوي على الأصناف والكميات والأسعار.</p></div><button type="button" class="modal-close" data-close-opening-inv aria-label="إغلاق">×</button></div><form id="opening-inv-form" class="form-stack modal-form"><div style="display:flex;align-items:center;justify-content:space-between;gap:var(--sp-12);flex-wrap:wrap;padding:var(--sp-12) var(--sp-12);border:1px solid var(--line);border-radius:var(--r-card);background:var(--surface-soft);"><div><strong>1. جهّز الشيت على القالب الرسمي</strong><div style="font-size:var(--fs-13);color:var(--muted);">يحتوي القالب على الأعمدة المطلوبة وتعليمات التعبئة وأمثلة جاهزة.</div></div><a class="button button-secondary button-sm" href="/api/inventory/opening-template.xlsx" download="قالب-المخزن-الافتتاحي-رف.xlsx">${icon('download', 14)} تحميل قالب الإكسيل</a></div><label>2. اختر ملف الإكسيل بعد تعبئته<input type="file" name="sheetFile" accept=".xlsx,.csv" style="height:auto;padding:var(--sp-8) var(--sp-8);" required></label><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:var(--sp-12);"><label>تاريخ المخزن الافتتاحي<input type="date" name="entryDate" value="${today}" required></label><label>ملاحظات (اختياري)<input name="notes" maxlength="300" placeholder="مثال: جرد البضاعة قبل بدء التشغيل"></label></div><div style="display:flex;gap:var(--sp-8);align-items:center;flex-wrap:wrap;"><button type="button" class="button button-secondary" id="opening-inv-preview-btn">فحص ومعاينة الشيت</button><span id="opening-inv-file-hint" style="font-size:var(--fs-13);color:var(--muted);"></span></div><div id="opening-inv-preview-area"></div><div class="modal-actions"><button type="button" class="button button-secondary" data-close-opening-inv>إلغاء</button><button type="submit" class="button button-primary" id="opening-inv-commit-btn" disabled>تأكيد وإضافة المخزن الافتتاحي</button></div></form></section></div>`;

  const closeModal = () => {
    modal.innerHTML = '';
  };
  modal.querySelectorAll('[data-close-opening-inv]').forEach((btn) => btn.addEventListener('click', closeModal));

  const form = modal.querySelector('#opening-inv-form');
  const fileInput = form?.querySelector('input[name="sheetFile"]');
  const previewBtn = modal.querySelector('#opening-inv-preview-btn');
  const commitBtn = modal.querySelector('#opening-inv-commit-btn');
  const previewArea = modal.querySelector('#opening-inv-preview-area');
  const fileHint = modal.querySelector('#opening-inv-file-hint');

  let stagedUpload = null;
  let lastPreview = null;
  let commitKey = crypto.randomUUID();
  let isCommitting = false;

  const renderPreview = (preview) => {
    if (!previewArea) return;
    const errors = preview.errors ?? [];
    const conflicts = preview.conflicts ?? [];
    const issues = [...errors, ...conflicts];
    const summary = preview.summary;

    previewArea.innerHTML = `
      <div class="inventory-summary opening-inv-preview-grid" style="margin:var(--sp-8) 0;">
        <div class="inventory-summary-card"><div><small>عدد الموديلات</small><strong>${summary.productCount}</strong></div></div>
        <div class="inventory-summary-card"><div><small>الألوان والمقاسات</small><strong>${summary.variantCount}</strong></div></div>
        <div class="inventory-summary-card"><div><small>إجمالي القطع</small><strong>${summary.totalUnits}</strong></div></div>
        <div class="inventory-summary-card"><div><small>إجمالي تكلفة البضاعة</small><strong class="table-total">${money(summary.totalCost)}</strong></div></div>
      </div>
      ${issues.length ? `
        <div style="padding:var(--sp-12) var(--sp-12);border-radius:var(--r-control);border:1px solid var(--rose);background:var(--rose-soft);color:var(--rose);margin-bottom:var(--sp-8);">
          <strong>يوجد ملاحظات يجب تصحيحها قبل الاستيراد (${issues.length}):</strong>
          <ul style="margin:var(--sp-4) 0 0;padding-inline-start:var(--sp-16);">
            ${issues.slice(0, 12).map((msg) => `<li>${escapeHtml(msg)}</li>`).join('')}
          </ul>
          ${issues.length> 12 ? `<div style="margin-top:var(--sp-4);font-size:var(--fs-12);">+ ${issues.length - 12} ملاحظة إضافية</div>` : ''}
        </div>
      ` : '<div style="padding:var(--sp-8) var(--sp-12);border-radius:var(--r-control);border:1px solid var(--green);background:var(--green-soft);color:var(--green);margin-bottom:var(--sp-8);">✓ الشيت سليم وجاهز لإضافة المخزن الافتتاحي.</div>'}
      <div class="table-scroll" style="max-height:260px;">
        <table>
          <thead>
            <tr>
              <th>الصنف</th>
              <th>الفئة</th>
              <th>الكود</th>
              <th>اللون / المقاس</th>
              <th>الكمية</th>
              <th>التكلفة</th>
              <th>سعر البيع</th>
              <th>الإجمالي</th>
            </tr>
          </thead>
          <tbody>
            ${preview.products.flatMap((prod) => prod.variants.map((v) => `
              <tr>
                <td><strong>${escapeHtml(prod.name)}</strong></td>
                <td>${escapeHtml(prod.category)}</td>
                <td><span class="sku-code">${escapeHtml(v.sku)}</span></td>
                <td>${escapeHtml([v.color, v.size].filter(Boolean).join(' / ') || 'قطعة واحدة')}</td>
                <td><strong>${v.quantity}</strong></td>
                <td class="table-total">${money(v.unitCost)}</td>
                <td class="table-total">${money(v.retailPrice)}</td>
                <td class="table-total">${money(v.lineCost)}</td>
              </tr>
            `)).join('')}
          </tbody>
        </table>
      </div>
    `;
  };

  fileInput?.addEventListener('change', () => {
    stagedUpload = null;
    lastPreview = null;
    commitKey = crypto.randomUUID();
    if (commitBtn) commitBtn.disabled = true;
    if (previewArea) previewArea.innerHTML = '';
    const file = fileInput.files?.[0];
    if (fileHint) fileHint.textContent = file ? `الملف المختار: ${file.name}` : '';
  });

  previewBtn?.addEventListener('click', async () => {
    const file = fileInput?.files?.[0];
    if (!file) {
      toast('اختر ملف الإكسيل أولًا', 'error');
      return;
    }
    previewBtn.disabled = true;
    if (commitBtn) commitBtn.disabled = true;
    try {
      const fileBase64 = await readFileAsBase64(file);
      stagedUpload = { filename: file.name, fileBase64 };
      commitKey = crypto.randomUUID();
      const preview = await api('/api/inventory/opening-import/preview', {
        method: 'POST',
        body: JSON.stringify({
          storeId: state.data.selectedStoreId,
          filename: file.name,
          fileBase64,
        }),
      });
      lastPreview = preview;
      renderPreview(preview);
      if (commitBtn) commitBtn.disabled = !preview.readyToCommit;
    } catch (error) {
      lastPreview = null;
      if (previewArea) {
        previewArea.innerHTML = `<div style="padding:var(--sp-12);border-radius:var(--r-control);border:1px solid var(--rose);background:var(--rose-soft);color:var(--rose);">${escapeHtml(error.message)}</div>`;
      }
      toast(error.message, 'error');
    } finally {
      previewBtn.disabled = false;
    }
  });

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isCommitting || !stagedUpload || !lastPreview?.readyToCommit) return;
    isCommitting = true;
    if (commitBtn) commitBtn.disabled = true;
    const fd = new FormData(event.currentTarget);
    try {
      const result = await api('/api/inventory/opening-import/commit', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: commitKey,
          storeId: state.data.selectedStoreId,
          filename: stagedUpload.filename,
          fileBase64: stagedUpload.fileBase64,
          entryDate: String(fd.get('entryDate') || today),
          notes: String(fd.get('notes') ?? '').trim() || undefined,
        }),
      });
      closeModal();
      invalidateFinancialCaches();
      await loadData(state.data.selectedStoreId);
      render();
      toast(`تمت إضافة المخزن الافتتاحي بنجاح (${result.summary.productCount} صنف / ${result.summary.totalUnits} قطعة)`);
    } catch (error) {
      isCommitting = false;
      if (commitBtn) commitBtn.disabled = false;
      toast(error.message, 'error');
    }
  });
}

function showInventoryProductDetails(product) {
  const modal = getModalRoot();
  const matrix = extractProductMatrix(product);
  const variants = matrix.activeVariants;
  const total = variants.reduce((sum, variant) => sum + BigInt(variant.quantity), 0n);
  const matrixGridHtml = matrix.isMatrix ? `
    <div class="matrix-section-box">
      <div class="matrix-quick-toolbar">
        <span><strong>مصفوفة الألوان × المقاسات للموديل (${escapeHtml(product.sku)})</strong></span>
        <span>إجمالي الرصيد: <strong>${total} قطعة</strong></span>
      </div>
      <div class="table-scroll">
        <table class="variant-matrix-table stock-2d-matrix">
          <thead>
            <tr>
              <th>اللون \\ المقاس</th>
              ${matrix.sizes.map((size) => `<th>مقاس ${escapeHtml(size)}</th>`).join('')}
              <th>إجمالي اللون</th>
            </tr>
          </thead>
          <tbody>
            ${matrix.colors.map((color) => {
              let rowTotal = 0n;
              const cells = matrix.sizes.map((size) => {
                const variant = matrix.matrixMap.get(`${color}:::${size}`);
                if (!variant) return '<td class="matrix-empty-cell">—</td>';
                const qty = BigInt(variant.quantity);
                rowTotal += qty;
                const low = qty <= BigInt(variant.reorderPoint);
                return `<td class="stock-matrix-cell ${qty === 0n ? 'cell-zero' : low ? 'cell-low' : 'cell-ok'}" title="${escapeHtml(variant.sku)}"><strong>${variant.quantity}</strong><small>${escapeHtml(variant.sku)}</small></td>`;
              }).join('');
              return `<tr><td><strong>${escapeHtml(color)}</strong></td>${cells}<td class="table-total"><strong>${rowTotal}</strong></td></tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>` : '';
  modal.innerHTML = `<div class="modal-backdrop"><section class="modal-card product-variants-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-product-title"><div class="modal-heading"><div><span class="eyebrow eyebrow-dark">تفاصيل الموديل والمقاسات</span><h2 id="inventory-product-title">${escapeHtml(product.name)} (${escapeHtml(product.sku)})</h2><p>إجمالي الرصيد: <strong>${total}</strong> قطعة · ${variants.length} تركيبة (لون/مقاس)</p></div><button type="button" class="modal-close" data-close-inventory-details aria-label="إغلاق">×</button></div>${matrixGridHtml}${variants.length ? `<details class="compact-disclosure" ${matrix.isMatrix ? '' : 'open'} style="margin: var(--sp-8) 0; border: 1px solid var(--line); border-radius:var(--r-control); overflow: hidden;"><summary style="padding: var(--sp-12) var(--sp-16);"><span>القائمة التفصيلية للتركيبات والأكواد</span><div style="display:flex;align-items:center;gap:var(--sp-8);"><span class="status-pill status-complete">${variants.length} تركيبة</span><span class="disclosure-chevron" style="width:28px;height:28px;" aria-hidden="true">${icon('chevron', 14)}</span></div></summary><div class="disclosure-content"><div class="table-scroll"><table><thead><tr><th>التركيبة</th><th>الكود</th><th>الكمية</th><th>حد التنبيه</th><th>${state.data.capabilities.cashierMode ? 'سعر البيع' : 'متوسط التكلفة'}</th><th>الحالة</th>${state.data.capabilities.canManageCatalog ? '<th>الإجراء</th>' : ''}</tr></thead><tbody>${variants.map((variant) => { const label = formatVariantAttributes(product, variant.attributes, 'النسخة الأساسية'); const low = BigInt(variant.quantity) <= BigInt(variant.reorderPoint); const removeAction = state.data.capabilities.canManageCatalog ? `<td>${BigInt(variant.quantity) === 0n ? `<button type="button" class="text-action product-delete" data-remove-variant="${variant.id}">حذف</button>` : '<small>صفّر الرصيد أولًا للحذف</small>'}</td>` : ''; return `<tr><td><strong>${escapeHtml(label)}</strong></td><td><span class="sku-code">${escapeHtml(variant.sku)}</span></td><td><strong>${variant.quantity}</strong></td><td>${variant.reorderPoint}</td><td>${state.data.capabilities.cashierMode ? ((variant.retailPrice ?? variant.price) ? money(variant.retailPrice ?? variant.price) : '—') : (variant.wac ? money(variant.wac) : '—')}</td><td>${low ? '<span class="status-pill status-low">مخزون منخفض</span>' : '<span class="status-pill status-complete">متوفر</span>'}</td>${removeAction}</tr>`; }).join('')}</tbody></table></div></div></details>` : '<div class="empty-row">لا توجد تركيبات نشطة لهذا المنتج.</div>'}<div class="modal-actions">${state.data.capabilities.canManageCatalog ? `<button type="button" class="button button-primary" id="inventory-order-again-btn">طلب هذا الموديل من تاجر</button><button type="button" class="button button-secondary" id="inventory-copy-model-btn">نسخ الموديل وتعديله</button><button type="button" class="button button-secondary" id="inventory-edit-model-btn">توسيع/تعديل الألوان والمقاسات</button>` : ''}<button type="button" class="button button-secondary" id="inventory-print-labels-btn">طباعة باركود العلب</button><button type="button" class="button button-secondary" data-close-inventory-details>إغلاق</button></div></section></div>`;
  if (state.data.capabilities.canManageCatalog) {
    const actions = modal.querySelector('.modal-actions');
    const archiveProductButton = document.createElement('button');
    archiveProductButton.type = 'button';
    archiveProductButton.className = 'button button-secondary';
    archiveProductButton.textContent = 'أرشفة المنتج';
    archiveProductButton.disabled = total !== 0n;
    archiveProductButton.title = total !== 0n ? 'يجب تصريف المخزون أولًا؛ سيبقى سجل الفواتير محفوظًا' : 'إخفاء المنتج من قوائم البيع مع الاحتفاظ بسجله';
    actions?.prepend(archiveProductButton);
    archiveProductButton.addEventListener('click', async () => {
      archiveProductButton.disabled = true;
      try {
        await api(`/api/products/${encodeURIComponent(product.id)}`, { method: 'DELETE' });
        invalidateFinancialCaches();
        await loadData(state.data.selectedStoreId);
        modal.innerHTML = '';
        render();
        toast('تم أرشفة المنتج مع الاحتفاظ بفواتيره وسجل مخزونه');
      } catch (error) {
        toast(error.message, 'error');
        archiveProductButton.disabled = total !== 0n;
      }
    });
  }
  modal.querySelectorAll('[data-close-inventory-details]').forEach((button) => button.addEventListener('click', () => { modal.innerHTML = ''; }));
  modal.querySelector('#inventory-print-labels-btn')?.addEventListener('click', () => showBarcodeLabelsModal({ product }));
  modal.querySelector('#inventory-order-again-btn')?.addEventListener('click', () => {
    if (!product.isActive || !variants.length) {
      toast('لا يمكن طلب موديل مؤرشف أو بلا تركيبات نشطة', 'error');
      return;
    }
    state.pendingOrderAgainProductId = product.id;
    state.page = 'suppliers';
    state.query = '';
    render();
  });
  const copyModelButton = modal.querySelector('#inventory-copy-model-btn');
  copyModelButton?.addEventListener('click', () => {
    modal.innerHTML = '';
    state.pendingCopyProductId = product.id;
    state.page = 'suppliers';
    state.query = '';
    render();
  });
  modal.querySelector('#inventory-edit-model-btn')?.addEventListener('click', () => showProductEditModal(product));
  modal.querySelectorAll('[data-remove-variant]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await api(`/api/products/${encodeURIComponent(product.id)}/variants/${encodeURIComponent(button.dataset.removeVariant)}`, { method: 'DELETE' });
      state.report = null;
      state.reportKey = null;
      state.productStats = null;
      state.supplierStats = null;
      state.analyticsKey = null;
      state.salesHistory = null;
      await loadData(state.data.selectedStoreId);
      render();
      const refreshedProduct = state.data.products.find((item) => item.id === product.id);
      if (refreshedProduct) showInventoryProductDetails(refreshedProduct);
      else modal.innerHTML = '';
      toast('تم إخفاء التركيبة من قوائم البيع مع الاحتفاظ بسجلها والفواتير القديمة');
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  }));
}

function showPosProductPickerModal(product) {
  const matrix = extractProductMatrix(product);
  const variants = matrix.activeVariants;
  if (!variants.length) return;
  const modal = getModalRoot();
  const pricingSummary = summarizeProductPricing(product);
  const totalStock = variants.reduce((sum, v) => sum + BigInt(v.quantity), 0n);
  const categoryName = state.data.categories.find((c) => c.id === product.categoryId)?.name ?? '';

  const sideHtml = `
    <aside class="pos-picker-side">
      <div class="pos-picker-image-box ${product.imagePath ? '' : 'is-empty'}">
        ${product.imagePath
          ? `<button type="button" class="pos-picker-image-trigger" data-zoom-pos-image aria-label="تكبير صورة المنتج">
              <img src="${escapeHtml(product.imagePath)}" alt="${escapeHtml(product.name)}" class="pos-picker-hero-img">
              <span class="pos-picker-zoom-hint">${icon('search', 12)} تكبير</span>
            </button>`
          : `<div class="pos-picker-no-image">${icon('box', 30)}<span>بدون صورة</span></div>`}
      </div>
      <div class="pos-picker-side-meta">
        <div class="pos-picker-badges">
          <span class="pos-picker-price-pill ${pricingSummary.allUnpriced ? 'is-unpriced' : ''}">${escapeHtml(pricingSummary.labelText)}</span>
          <span class="pos-picker-stock-pill">${product.itemKind === 'SERVICE' ? 'خدمة متاحة' : `${totalStock} متاح`}</span>
        </div>
        ${(product.brand || categoryName) ? `<div class="pos-picker-meta-line">${[product.brand, categoryName].filter(Boolean).map(escapeHtml).join(' · ')}</div>` : ''}
        ${product.description ? `<p class="pos-picker-desc">${escapeHtml(product.description)}</p>` : ''}
      </div>
    </aside>
  `;

  const groupedHtml = matrix.isMatrix
    ? `<div class="pos-matrix-picker">${matrix.colors.map((color) => {
      const colorVariants = matrix.sizes.map((size) => matrix.matrixMap.get(`${color}:::${size}`)).filter(Boolean);
      const colorStock = colorVariants.reduce((sum, v) => sum + BigInt(v.quantity ?? 0), 0n);
      return `<div class="pos-color-group"><div class="pos-color-title"><span>اللون: <strong>${escapeHtml(color)}</strong></span><small>${product.itemKind === 'SERVICE' ? `${colorVariants.length} خيار` : `${colorStock} متاح`}</small></div><div class="pos-size-grid">${matrix.sizes.map((size) => {
        const variant = matrix.matrixMap.get(`${color}:::${size}`);
        if (!variant) return '';
        const unavailable = product.itemKind === 'PRODUCT' && BigInt(variant.quantity) <= 0n;
        const unpriced = BigInt(variant.price?.amount ?? 0) <= 0n;
        const disabled = unavailable || unpriced;
        return `<button type="button" class="pos-size-tile ${disabled ? 'tile-empty' : ''}" data-pos-variant="${variant.id}" ${disabled ? 'disabled' : ''}><strong>${escapeHtml(size)}</strong><span>${unpriced ? 'غير مسعّر' : money(variant.price)}</span><small>${unavailable ? 'نفد' : unpriced ? 'سعّره أولاً' : `متاح ${variant.quantity}`}</small></button>`;
      }).join('')}</div></div>`;
    }).join('')}</div>`
    : `<div class="pos-single-picker-grid">${variants.map((variant) => {
      const label = formatVariantAttributes(product, variant.attributes, product.name);
      const unavailable = product.itemKind === 'PRODUCT' && BigInt(variant.quantity) <= 0n;
      const unpriced = BigInt(variant.price?.amount ?? 0) <= 0n;
      const disabled = unavailable || unpriced;
      return `<button type="button" class="pos-single-variant-btn" data-pos-variant="${variant.id}" ${disabled ? 'disabled' : ''}>
        <div>
          <strong>${escapeHtml(label)}</strong>
          <small>${escapeHtml(variant.sku)} · ${unpriced ? 'غير مسعّر' : money(variant.price)} · ${unavailable ? 'نفد المخزون' : `متاح ${variant.quantity}`}</small>
        </div>
        <span class="pos-single-variant-cta">${unavailable ? 'غير متوفر' : unpriced ? 'غير مسعّر' : 'إضافة للفاتورة +'}</span>
      </button>`;
    }).join('')}</div>`;

  modal.innerHTML = `<div class="modal-backdrop"><section class="modal-card product-variants-modal pos-picker-modal" role="dialog" aria-modal="true"><div class="modal-heading"><div><span class="sku-code" style="margin-bottom:var(--sp-4);display:inline-block;">${escapeHtml(product.sku)}</span><h2>${escapeHtml(product.name)}</h2></div><button type="button" class="modal-close" data-close-modal>×</button></div><div class="pos-picker-body pos-picker-split">${sideHtml}<div class="pos-picker-main">${groupedHtml}</div></div></section></div>`;
  modal.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { modal.innerHTML = ''; }));
  modal.querySelector('[data-zoom-pos-image]')?.addEventListener('click', () => {
    if (!product.imagePath) return;
    const box = document.createElement('div');
    box.className = 'pos-image-lightbox';
    box.innerHTML = `<div class="pos-image-lightbox-card"><div class="pos-image-lightbox-head"><div><strong>${escapeHtml(product.name)}</strong> <span class="sku-code">${escapeHtml(product.sku)}</span></div><button type="button" class="modal-close" data-close-zoom aria-label="إغلاق التكبير">×</button></div><img src="${escapeHtml(product.imagePath)}" alt="${escapeHtml(product.name)}"></div>`;
    modal.append(box);
    box.querySelector('[data-close-zoom]')?.addEventListener('click', () => box.remove());
    box.addEventListener('click', (ev) => { if (ev.target === box) box.remove(); });
  });
  modal.querySelectorAll('[data-pos-variant]').forEach((choice) => choice.addEventListener('click', () => {
    const id = choice.dataset.posVariant;
    modal.innerHTML = '';
    addToCart(id);
  }));
}

function syncPosSplitInputsOnTotalChange() {
  if (state.paymentMethod !== 'SPLIT' || !state.cart.length) return;
  const { decimals, totalMinor } = computePosCartState();
  if (totalMinor <= 0n) return;
  try {
    if (state.splitLastEdited === 'electronic' && String(state.splitElectronicRaw ?? '').trim()) {
      const elec = BigInt(toMinor(state.splitElectronicRaw, decimals));
      if (elec> 0n && elec < totalMinor) {
        state.splitCashRaw = minorToDecimalInput(totalMinor - elec, decimals);
        const cashInput = document.querySelector('#pos-split-cash');
        if (cashInput && document.activeElement !== cashInput) cashInput.value = state.splitCashRaw;
      }
      return;
    }
    if (String(state.splitCashRaw ?? '').trim()) {
      const cash = BigInt(toMinor(state.splitCashRaw, decimals));
      if (cash> 0n && cash < totalMinor) {
        state.splitElectronicRaw = minorToDecimalInput(totalMinor - cash, decimals);
        const elecInput = document.querySelector('#pos-split-electronic');
        if (elecInput && document.activeElement !== elecInput) elecInput.value = state.splitElectronicRaw;
      }
    }
  } catch { /* wait for valid input */ }
}

function syncPosTotalsDom() {
  syncPosSplitInputsOnTotalChange();
  const cartState = computePosCartState();
  const { currency, decimals, subtotalMinor, discountMinor, totalMinor, totalPieces, errorMessage, hasError } = cartState;
  const piecesEl = document.querySelector('#pos-total-pieces');
  const subtotalEl = document.querySelector('#pos-subtotal-summary');
  const discSummaryEl = document.querySelector('#pos-discount-summary');
  const grandEl = document.querySelector('#pos-grand-total');
  const errEl = document.querySelector('#pos-input-error');
  const checkoutBtn = document.querySelector('#checkout-button');
  if (piecesEl) piecesEl.textContent = totalPieces.toString();
  if (subtotalEl) subtotalEl.textContent = money({ amount: subtotalMinor.toString(), currency, decimals });
  if (discSummaryEl) discSummaryEl.textContent = money({ amount: discountMinor.toString(), currency, decimals });
  if (grandEl) grandEl.textContent = money({ amount: totalMinor.toString(), currency, decimals });
  if (checkoutBtn) {
    const strong = checkoutBtn.querySelector('strong');
    if (strong) strong.textContent = money({ amount: totalMinor.toString(), currency, decimals });
    checkoutBtn.disabled = Boolean(!state.data?.activeShift || state.pendingCheckout || !state.cart.length || state.isSaving || hasError);
  }
  if (errEl) {
    errEl.textContent = errorMessage;
    errEl.style.display = hasError ? 'block' : 'none';
  }
  for (const item of state.cart) {
    const raw = normalizeLocalizedNumberInput(item.rawQuantity !== undefined ? item.rawQuantity : item.quantity);
    const lineEl = document.querySelector(`[data-line-total="${item.variantId}"]`);
    if (lineEl) {
      const lineMinor = /^[1-9]\d{0,5}$/.test(raw) ? (BigInt(item.price.amount) * BigInt(raw)).toString() : '0';
      lineEl.textContent = money({ ...item.price, amount: lineMinor });
    }
  }
}

function bindPos() {
  const isCheckoutLocked = Boolean(state.pendingCheckout);
  const search = document.querySelector('#pos-search');
  if (search && !isCheckoutLocked && document.activeElement?.tagName !== 'INPUT') {
    search.focus();
  }
  search?.addEventListener('input', (event) => {
    if (state.pendingCheckout) return;
    state.query = event.target.value;
    const cursor = event.target.selectionStart;
    render();
    const next = document.querySelector('#pos-search');
    next?.focus();
    next?.setSelectionRange(cursor, cursor);
  });
  search?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (state.pendingCheckout) return;
    const term = event.target.value.trim().toLowerCase();
    if (!term) {
      search.focus();
      return;
    }
    const match = (state.data.products ?? [])
      .filter((product) => product.isActive)
      .flatMap((product) =>
        (product.variants ?? [])
          .filter((variant) => variant.isActive)
          .map((variant) => ({ ...variant, productName: product.name, productId: product.id })),
      )
      .find((variant) => variant.barcode?.toLowerCase() === term || variant.sku.toLowerCase() === term);
    if (match) {
      addToCart(match.id);
      document.querySelector('#pos-search')?.focus();
      return;
    }
    state.query = '';
    toast('الباركود غير مسجل في النظام', 'error');
    render();
    const nextSearch = document.querySelector('#pos-search');
    if (nextSearch) {
      nextSearch.value = '';
      nextSearch.focus();
    }
  });
  document.querySelectorAll('[data-pos-cat]').forEach((chip) => chip.addEventListener('click', () => {
    if (state.pendingCheckout) return;
    state.posCategory = chip.dataset.posCat || null;
    render();
  }));
  document.querySelectorAll('[data-pick-product]').forEach((button) => button.addEventListener('click', () => {
    if (state.pendingCheckout) return;
    const product = state.data.products.find((item) => item.id === button.dataset.pickProduct);
    if (!product) return;
    const matrix = extractProductMatrix(product);
    const variants = matrix.activeVariants;
    if (variants.length === 1 && !product.imagePath) { addToCart(variants[0].id); return; }
    showPosProductPickerModal(product);
  }));
  document.querySelectorAll('[data-qty]').forEach((button) => button.addEventListener('click', () => changeQuantity(button.dataset.qty, Number(button.dataset.delta))));
  document.querySelectorAll('[data-qty-input]').forEach((input) => {
    input.addEventListener('input', () => {
      if (state.pendingCheckout) return;
      const item = state.cart.find((l) => l.variantId === input.dataset.qtyInput);
      if (!item) return;
      state.cartIdempotencyKey = null;
      const val = input.value;
      item.rawQuantity = val;
      const trimmed = normalizeLocalizedNumberInput(val);
      if (/^[1-9]\d{0,5}$/.test(trimmed)) {
        const parsed = Number(trimmed);
        if (!item.stockTracked || BigInt(parsed) <= BigInt(item.available)) {
          item.quantity = parsed;
        }
      }
      syncPosTotalsDom();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        syncPosTotalsDom();
        const cartState = computePosCartState();
        if (cartState.hasError) toast(cartState.errorMessage, 'error');
      }
    });
  });
  const discountInput = document.querySelector('#pos-discount-input');
  discountInput?.addEventListener('input', () => {
    if (state.pendingCheckout) return;
    state.cartIdempotencyKey = null;
    state.cartDiscountRaw = discountInput.value;
    syncPosTotalsDom();
  });
  discountInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      syncPosTotalsDom();
      const cartState = computePosCartState();
      if (cartState.hasError) toast(cartState.errorMessage, 'error');
    }
  });
  document.querySelectorAll('[data-remove]').forEach((button) => button.addEventListener('click', () => {
    if (state.pendingCheckout) return;
    state.cartIdempotencyKey = null;
    state.cart = state.cart.filter((item) => item.variantId !== button.dataset.remove);
    if (!state.cart.length) {
      state.cartDiscountRaw = '';
      state.splitCashRaw = '';
      state.splitElectronicRaw = '';
    }
    render();
  }));
  document.querySelector('#clear-cart')?.addEventListener('click', () => {
    if (state.pendingCheckout) return;
    state.cart = [];
    state.cartDiscountRaw = '';
    state.splitCashRaw = '';
    state.splitElectronicRaw = '';
    state.cartIdempotencyKey = null;
    render();
  });
  document.querySelectorAll('[data-method]').forEach((button) => button.addEventListener('click', () => {
    if (state.pendingCheckout) return;
    const nextMethod = button.dataset.method;
    if (state.paymentMethod !== nextMethod) state.cartIdempotencyKey = null;
    state.paymentMethod = nextMethod;
    if (nextMethod === 'SPLIT' && state.cart.length) {
      const { decimals, totalMinor } = computePosCartState();
      if (!String(state.splitCashRaw ?? '').trim() && !String(state.splitElectronicRaw ?? '').trim() && totalMinor> 1n) {
        const cashHalf = totalMinor / 2n;
        const elecHalf = totalMinor - cashHalf;
        state.splitLastEdited = 'cash';
        state.splitCashRaw = minorToDecimalInput(cashHalf, decimals);
        state.splitElectronicRaw = minorToDecimalInput(elecHalf, decimals);
      }
    }
    render();
  }));
  const splitCashInput = document.querySelector('#pos-split-cash');
  splitCashInput?.addEventListener('input', () => {
    if (state.pendingCheckout) return;
    state.cartIdempotencyKey = null;
    state.splitLastEdited = 'cash';
    state.splitCashRaw = splitCashInput.value;
    syncPosTotalsDom();
  });
  const splitElecInput = document.querySelector('#pos-split-electronic');
  splitElecInput?.addEventListener('input', () => {
    if (state.pendingCheckout) return;
    state.cartIdempotencyKey = null;
    state.splitLastEdited = 'electronic';
    state.splitElectronicRaw = splitElecInput.value;
    syncPosTotalsDom();
  });
  document.querySelector('#pos-split-elec-method')?.addEventListener('change', (ev) => {
    if (state.pendingCheckout) return;
    state.cartIdempotencyKey = null;
    state.splitElectronicMethod = ev.currentTarget.value === 'MOBILE' ? 'MOBILE' : 'CARD';
  });
  document.querySelector('#retry-pending-checkout-btn')?.addEventListener('click', () => void doCheckout(true));
  document.querySelector('#discard-pending-checkout-btn')?.addEventListener('click', async () => {
    const pending = state.pendingCheckout;
    if (state.isSaving || !pending) return;
    const statusStoreId = pending.storeId || state.data?.selectedStoreId || '';
    state.isSaving = true;
    render();
    let statusRes;
    try {
      const qs = statusStoreId ? `?storeId=${encodeURIComponent(statusStoreId)}` : '';
      statusRes = await api(`/api/checkout/status/${encodeURIComponent(pending.idempotencyKey)}${qs}`);
    } catch (error) {
      state.isSaving = false;
      render();
      toast(`تعذر التحقق من حالة الفاتورة. ${error.message}`, 'error');
      return;
    }
    if (statusRes?.found && statusRes.sale) {
      await finalizeCompletedCheckout(statusRes.sale, { recoveredFromStatus: true });
      return;
    }
    state.isSaving = false;
    render();
    const accepted = await showConfirmModal({
      title: 'تجاهل الفاتورة المعلّقة',
      message: 'هذه الفاتورة لم تُسجّل بعد. هل تريد إلغاءها وإفراغ السلة؟',
      confirmText: 'نعم، مسح السلة',
      cancelText: 'إلغاء',
      danger: true,
    });
    if (!accepted) return;
    if (!clearPendingCheckoutStorage()) {
      toast('تعذر مسح الفاتورة المعلّقة. حاول مرة أخرى.', 'error');
      return;
    }
    state.cart = [];
    state.cartDiscountRaw = '';
    state.splitCashRaw = '';
    state.splitElectronicRaw = '';
    render();
    toast('تم التحقق من عدم حفظ الفاتورة ومسح العملية المعلقة');
  });
  document.querySelector('#checkout-button')?.addEventListener('click', () => void doCheckout(false));
  document.querySelector('#pos-start-shift-now-btn')?.addEventListener('click', () => {
    showStartShiftModal();
  });
  document.querySelector('#cart-start-shift-btn')?.addEventListener('click', () => {
    showStartShiftModal();
  });
  document.querySelector('#pos-end-shift-now-btn')?.addEventListener('click', () => {
    showEndShiftModal();
  });
}

function addToCart(variantId) {
  if (state.pendingCheckout) {
    toast('السلة مقفلة بسبب وجود عملية بيع معلقة — أعد المحاولة أو راجع الفواتير أولاً', 'error');
    return;
  }
  if (!state.data?.activeShift) {
    toast('يجب بدء الشيفت أولاً قبل إجراء أي عملية بيع', 'error');
    showStartShiftModal();
    return;
  }
  const product = state.data.products.find((item) => item.variants.some((variant) => variant.id === variantId));
  const variant = product?.variants.find((item) => item.id === variantId);
  if (!product || !variant) return;
  const stockTracked = product.itemKind !== 'SERVICE';
  if (stockTracked && BigInt(variant.quantity) <= 0n) { toast('الصنف غير متوفر في المخزون', 'error'); return; }
  if (BigInt(variant.price?.amount ?? 0) <= 0n) {
    toast('لم يتم تسعير هذا الصنف للبيع بعد — حدّد سعر البيع عند الشراء من التاجر أو من تعديل المنتج', 'error');
    return;
  }
  state.cartIdempotencyKey = null;
  const existing = state.cart.find((item) => item.variantId === variantId);
  if (existing) {
    if (stockTracked && BigInt(existing.quantity)>= BigInt(variant.quantity)) { toast('الكمية المطلوبة أكبر من الرصيد المتاح', 'error'); return; }
    existing.quantity += 1;
    existing.rawQuantity = undefined;
  } else {
    const optionLabel = formatVariantAttributes(product, variant.attributes, '');
    state.cart.push({ variantId, productId: product.id, name: optionLabel ? `${product.name} · ${optionLabel}` : product.name, sku: variant.sku, price: variant.price, quantity: 1, available: variant.quantity, stockTracked });
  }
  state.query = '';
  render();
}

function changeQuantity(variantId, delta) {
  if (state.pendingCheckout) return;
  const item = state.cart.find((line) => line.variantId === variantId);
  if (!item) return;
  const normalizedRaw = normalizeLocalizedNumberInput(item.rawQuantity);
  const curQty = (item.rawQuantity !== undefined && !/^[1-9]\d{0,5}$/.test(normalizedRaw)) ? item.quantity : Number(item.rawQuantity !== undefined ? normalizedRaw : item.quantity);
  if (delta> 0 && item.stockTracked && BigInt(curQty)>= BigInt(item.available)) { toast('الكمية المطلوبة أكبر من الرصيد المتاح', 'error'); return; }
  state.cartIdempotencyKey = null;
  item.rawQuantity = undefined;
  item.quantity = curQty + delta;
  if (item.quantity < 1) state.cart = state.cart.filter((line) => line.variantId !== variantId);
  if (!state.cart.length) {
    state.cartDiscountRaw = '';
    state.splitCashRaw = '';
    state.splitElectronicRaw = '';
  }
  render();
}

async function finalizeCompletedCheckout(sale, { recoveredFromStatus = false } = {}) {
  if (!clearPendingCheckoutStorage()) {
    state.pendingCheckout = null;
    state.cartIdempotencyKey = null;
  }
  state.cart = [];
  state.cartDiscountRaw = '';
  state.splitCashRaw = '';
  state.splitElectronicRaw = '';
  state.isSaving = false;
  invalidateFinancialCaches();
  state.salesHistoryTotal = undefined;
  state.salesHistorySearch = '';
  await loadData(state.data.selectedStoreId);
  state.page = 'pos';
  render();
  toast(recoveredFromStatus ? `تم العثور على الفاتورة ${sale.saleNumber} محفوظة مسبقًا وتم استكمالها` : `تم حفظ الفاتورة ${sale.saleNumber} بنجاح`);
  void showThermalReceiptModal(sale.id);
}

async function doCheckout(isPendingRetry = false) {
  if (!state.data?.activeShift) {
    toast('يجب بدء الشيفت أولاً قبل إجراء أي عملية بيع', 'error');
    showStartShiftModal();
    return;
  }
  if (state.isSaving) return;
  if (state.pendingCheckout && !isPendingRetry) {
    toast('توجد عملية بيع معلقة غير مؤكدة — استخدم زر إعادة المحاولة بنفس الفاتورة', 'error');
    return;
  }

  let pendingRecord = state.pendingCheckout;
  if (!isPendingRetry) {
    if (!state.cart.length) return;
    const cartState = computePosCartState();
    if (cartState.hasError) {
      syncPosTotalsDom();
      toast(cartState.errorMessage, 'error');
      return;
    }
    try {
      await requireMutationConfirmation('إتمام عملية البيع وتحديث المخزون والدرج');
    } catch (confirmErr) {
      if (!confirmErr?.isCancelled) toast(confirmErr.message, 'error');
      return;
    }
    const idempotencyKey = state.cartIdempotencyKey || crypto.randomUUID();
    state.cartIdempotencyKey = idempotencyKey;
    const payload = {
      storeId: state.data.selectedStoreId,
      idempotencyKey,
      items: state.cart.map((item) => ({ variantId: item.variantId, quantity: String(item.quantity) })),
    };
    if (state.paymentMethod === 'SPLIT') {
      payload.payments = [
        { method: 'CASH', amountMinor: cartState.splitCashMinor.toString() },
        { method: state.splitElectronicMethod, amountMinor: cartState.splitElectronicMinor.toString() },
      ];
    } else {
      payload.payment = { method: state.paymentMethod, amount: cartState.totalMinor.toString() };
    }
    if (cartState.discountMinor> 0n) {
      payload.cartDiscount = cartState.discountMinor.toString();
    }
    pendingRecord = {
      idempotencyKey,
      tenantId: state.data?.tenantId || '',
      storeId: state.data.selectedStoreId,
      userId: state.user?.id ?? state.data?.user?.id ?? '',
      payload,
      cart: state.cart.map((item) => ({ ...item })),
      cartDiscountRaw: state.cartDiscountRaw,
      paymentMethod: state.paymentMethod,
      splitCashRaw: state.splitCashRaw,
      splitElectronicRaw: state.splitElectronicRaw,
      splitElectronicMethod: state.splitElectronicMethod,
      splitLastEdited: state.splitLastEdited,
      status: 'submitting',
      createdAt: new Date().toISOString(),
      lastError: '',
    };
  } else if (!pendingRecord) {
    return;
  } else {
    pendingRecord = { ...pendingRecord, status: 'submitting' };
  }

  if (!savePendingCheckoutToStorage(pendingRecord)) {
    toast('تعذر حفظ حالة الفاتورة مؤقتًا. أعد فتح الصفحة وحاول مرة أخرى.', 'error');
    return;
  }
  state.isSaving = true;
  render();
  try {
    const result = await api('/api/checkout', {
      method: 'POST',
      skipConfirm: true,
      body: JSON.stringify(pendingRecord.payload),
    });
    await finalizeCompletedCheckout(result);
  } catch (error) {
    state.isSaving = false;
    const isClientRejection = !error?.isCancelled && Number.isInteger(error?.status) && error.status>= 400 && error.status < 500;
    if (isClientRejection) {
      clearPendingCheckoutStorage();
      await loadData(state.data.selectedStoreId).catch(() => {});
      for (const item of state.cart) {
        const latestProd = state.data?.products?.find((p) => p.variants?.some((v) => v.id === item.variantId));
        const latestVar = latestProd?.variants?.find((v) => v.id === item.variantId);
        if (latestVar) item.available = latestVar.quantity;
      }
      toast(error.message, 'error');
    } else {
      const ambiguousRecord = {
        ...pendingRecord,
        status: 'ambiguous',
        lastError: error.message,
      };
      if (!savePendingCheckoutToStorage(ambiguousRecord)) {
        state.pendingCheckout = ambiguousRecord;
      }
      toast(`${error.message} — اضغط «إعادة محاولة الحفظ» لتفادي تكرار الفاتورة.`, 'error');
    }
    render();
  }
}

let stocktakeFlushTimer = null;

function playStocktakeBeep(ok = true) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctxAudio = new AudioCtx();
    const osc = ctxAudio.createOscillator();
    const gain = ctxAudio.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(ok ? 920 : 250, ctxAudio.currentTime);
    gain.gain.setValueAtTime(0.06, ctxAudio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctxAudio.currentTime + (ok ? 0.08 : 0.16));
    osc.connect(gain);
    gain.connect(ctxAudio.destination);
    osc.start();
    osc.stop(ctxAudio.currentTime + (ok ? 0.08 : 0.16));
    setTimeout(() => { try { void ctxAudio.close(); } catch { /* audio context already closed */ } }, 250);
  } catch { /* audio feedback is optional */ }
}

function stocktakeScopeLabel(scope, categoryName) {
  if (scope === 'FULL') return 'جرد شامل للمحل';
  if (scope === 'CATEGORY') return categoryName ? `جرد تصنيف: ${categoryName}` : 'جرد تصنيف محدد';
  return 'جرد انتقائي / سريع';
}

function stocktakeStatusMeta(status) {
  if (status === 'COMMITTED') return { label: 'معتمد ومرحل', cls: 'status-complete' };
  if (status === 'CANCELLED') return { label: 'ملغى', cls: 'status-low' };
  return { label: 'مسودة قيد العدّ', cls: 'stocktake-status-draft' };
}

function signedMoneyText(value) {
  if (!value) return '—';
  const minor = BigInt(String(value.amount ?? '0'));
  const formatted = money(value);
  return minor> 0n ? `+${formatted}` : formatted;
}

function stocktakeLineMatchesFilter(line, session, tab, queryText, categoryId) {
  if (categoryId && line.categoryId !== categoryId) return false;
  if (tab === 'UNCOUNTED' && line.countedQuantity !== null) return false;
  if (tab === 'VARIANCE' && (session.blindHidden || line.countedQuantity === null || line.varianceQty === 0)) return false;
  if (tab === 'MATCHED' && (session.blindHidden || line.countedQuantity === null || line.varianceQty !== 0)) return false;
  const q = String(queryText ?? '').trim().toLowerCase();
  if (!q) return true;
  const haystack = `${line.productName} ${line.variantLabel ?? ''} ${line.sku} ${line.barcode ?? ''} ${line.categoryName ?? ''}`.toLowerCase();
  return haystack.includes(q);
}

function collectEligibleStocktakeVariants(detail) {
  const products = state.data?.products ?? [];
  const allowZero = Boolean(detail?.session?.includeZeroStock);
  const existingIds = new Set((detail?.lines ?? []).map((l) => l.variantId));
  const options = [];
  for (const product of products) {
    if (product.itemKind === 'SERVICE' || product.isActive === false) continue;
    for (const v of product.variants ?? []) {
      if (v.isActive === false || existingIds.has(v.id)) continue;
      if (!allowZero && Number(v.quantity ?? 0) <= 0) continue;
      const attrs = formatVariantAttributes(product, v.attributes, '');
      options.push({
        variantId: v.id,
        label: attrs ? `${product.name} — ${attrs} (${v.sku})` : `${product.name} (${v.sku})`,
      });
    }
  }
  return options;
}

function renderStocktakeRowVarianceHtml(line, session) {
  if (session.blindHidden) {
    return '<span class="stocktake-blind-tag">مخفي (جرد أعمى)</span>';
  }
  if (line.countedQuantity === null || line.varianceQty === null) {
    return '<span class="stocktake-var-pill is-pending">بانتظار العدّ</span>';
  }
  if (line.varianceQty> 0) {
    return `<span class="stocktake-var-pill is-surplus">+${line.varianceQty} زيادة</span>`;
  }
  if (line.varianceQty < 0) {
    return `<span class="stocktake-var-pill is-shortage">${line.varianceQty} عجز</span>`;
  }
  return '<span class="stocktake-var-pill is-matched">متطابق (0)</span>';
}

function renderStocktakeFinancialCellHtml(line, session, decimals, currency) {
  if (session.blindHidden) {
    return `<small class="stocktake-muted">التكلفة: ${money(line.unitWac)}</small>`;
  }
  const showOverrideInput = session.status === 'DRAFT' && (line.needsSurplusCost || line.overrideUnitCost !== null) && line.varianceQty !== null && line.varianceQty> 0;
  const costSummary = line.countedQuantity === null || line.varianceQty === null || line.varianceQty === 0
    ? `<small class="stocktake-muted">متوسط التكلفة: ${money(line.unitWac)}</small>`
    : `<strong class="${line.varianceQty> 0 ? 'stocktake-text-surplus' : 'stocktake-text-shortage'}">${signedMoneyText(line.varianceCost)}</strong><small class="stocktake-muted">بسعر البيع: ${signedMoneyText(line.varianceRetail)}</small>`;
  if (!showOverrideInput) return `<div class="stocktake-fin-cell">${costSummary}</div>`;
  const val = line.overrideUnitCost ? decimalPrice(line.overrideUnitCost) : '';
  return `<div class="stocktake-fin-cell">${costSummary}<label class="stocktake-override-cost-wrap ${line.needsSurplusCost ? 'is-required' : ''}"><span>تكلفة وحدة للزيادة (${escapeHtml(currency)}):</span><input type="text" inputmode="decimal" class="stocktake-cost-input" data-line-id="${line.id}" value="${escapeHtml(val)}" placeholder="مثال: 50"></label></div>`;
}

function resetStocktakeUiState({ keepList = false, keepActive = false } = {}) {
  if (!keepList) {
    state.stocktakeList = null;
    state.stocktakeListStoreId = null;
    state.stocktakeListError = null;
  }
  if (!keepActive) state.stocktakeActive = null;
  state.stocktakeTab = 'ALL';
  state.stocktakeQuery = '';
  state.stocktakeCategory = '';
  state.stocktakeSmartQuery = '';
  state.stocktakeSmartHighlight = 0;
  state.stocktakeSmartOpen = false;
  state.stocktakeLastScans = [];
  state.stocktakeDirtyMap = {};
  state.stocktakeLastSavedAt = null;
}

function recordStocktakeLastScan(line) {
  if (!line) return;
  const nextList = (state.stocktakeLastScans ?? []).filter((s) => s.lineId !== line.id);
  nextList.unshift({
    lineId: line.id,
    productName: line.variantLabel ? `${line.productName} (${line.variantLabel})` : line.productName,
    countedQuantity: line.countedQuantity,
  });
  state.stocktakeLastScans = nextList.slice(0, 6);
}

function buildStocktakeProductMap() {
  const map = new Map();
  for (const product of state.data?.products ?? []) map.set(product.id, product);
  return map;
}

function findStocktakeSmartMatches(queryText, detail) {
  const q = String(queryText ?? '').trim().toLowerCase();
  const lines = detail?.lines ?? [];
  const lineByVariantId = new Map(lines.map((l) => [l.variantId, l]));
  const productById = buildStocktakeProductMap();
  const categoryNameById = new Map((state.data?.categories ?? []).map((c) => [c.id, c.name]));

  const lineMatches = [];
  for (const l of lines) {
    const haystack = `${l.productName} ${l.variantLabel ?? ''} ${l.sku} ${l.barcode ?? ''} ${l.categoryName ?? ''}`.toLowerCase();
    if (!q || haystack.includes(q)) {
      const exactCode = Boolean(q) && ((l.barcode && l.barcode.toLowerCase() === q) || l.sku.toLowerCase() === q);
      lineMatches.push({
        kind: 'line',
        score: exactCode ? 3 : 2,
        lineId: l.id,
        variantId: l.variantId,
        productId: l.productId,
        productName: l.productName,
        variantLabel: l.variantLabel || '',
        categoryName: l.categoryName || '',
        sku: l.sku,
        barcode: l.barcode || '',
        expectedQuantity: l.expectedQuantity,
        countedQuantity: l.countedQuantity,
        imageProduct: productById.get(l.productId) ?? null,
      });
    }
  }

  const catalogMatches = [];
  const allowZeroCatalog = Boolean(detail?.session?.includeZeroStock);
  for (const product of state.data?.products ?? []) {
    if (product.itemKind === 'SERVICE' || product.isActive === false) continue;
    const catName = categoryNameById.get(product.categoryId) ?? '';
    for (const v of product.variants ?? []) {
      if (v.isActive === false || lineByVariantId.has(v.id)) continue;
      const variantLabel = formatVariantAttributes(product, v.attributes, '');
      const haystack = `${product.name} ${product.brand ?? ''} ${variantLabel} ${product.sku} ${v.sku} ${v.barcode ?? ''} ${catName}`.toLowerCase();
      if (!q || haystack.includes(q)) {
        const exactCode = Boolean(q) && ((v.barcode && v.barcode.toLowerCase() === q) || v.sku.toLowerCase() === q || product.sku.toLowerCase() === q);
        if (!allowZeroCatalog && !exactCode && Number(v.quantity ?? 0) <= 0) continue;
        catalogMatches.push({
          kind: 'catalog',
          score: exactCode ? 3 : 1,
          lineId: null,
          variantId: v.id,
          productId: product.id,
          productName: product.name,
          variantLabel,
          categoryName: catName,
          sku: v.sku,
          barcode: v.barcode || '',
          expectedQuantity: Number(v.quantity ?? 0),
          countedQuantity: null,
          imageProduct: product,
        });
      }
    }
  }

  const combined = [...lineMatches, ...catalogMatches];
  combined.sort((a, b) => (b.score - a.score) || (a.kind === b.kind ? 0 : a.kind === 'line' ? -1 : 1));
  return combined.slice(0, 12);
}

function renderStocktakeVariantChipsHtml(variantLabel) {
  if (!variantLabel) return '';
  return String(variantLabel)
    .split(' · ')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const colonIdx = part.indexOf(':');
      if (colonIdx> 0) {
        const key = part.slice(0, colonIdx).trim();
        const val = part.slice(colonIdx + 1).trim();
        return `<span class="stocktake-attr-chip"><em>${escapeHtml(key)}:</em> <b>${escapeHtml(val)}</b></span>`;
      }
      return `<span class="stocktake-attr-chip"><b>${escapeHtml(part)}</b></span>`;
    })
    .join('');
}

function renderStocktakeSmartDropdownHtml(queryText, detail) {
  if (!state.stocktakeSmartOpen) return '';
  const hasQuery = String(queryText ?? '').trim().length> 0;
  if (!hasQuery && !state.stocktakeNoScanner) return '';
  const matches = findStocktakeSmartMatches(queryText, detail);
  const step = Math.max(1, Number(state.stocktakeScanStep) || 1);
  if (!matches.length) {
    return `<div class="stocktake-smart-empty">لا يوجد صنف مطابق لـ "<strong>${escapeHtml(queryText.trim())}</strong>" — جرب كلمة أخرى من اسم المنتج أو اللون أو المقاس.</div>`;
  }
  const safeHighlight = Math.max(0, Math.min(state.stocktakeSmartHighlight ?? 0, matches.length - 1));
  return `<div  role="listbox">
    <div class="stocktake-smart-head">
      <span>${hasQuery ? `نتائج مطابقة (${matches.length})` : `اختيار سريع بدون اسكانر (${matches.length})`}</span>
      <small>اضغط Enter أو اختر الصنف للعدّ مباشرة</small>
    </div>
    ${matches.map((m, idx) => {
      const thumb = m.imageProduct?.imagePath
        ? renderProductThumb(m.imageProduct, escapeHtml(m.productName.slice(0, 1)))
        : escapeHtml(m.productName.slice(0, 1));
      const actionHtml = m.kind === 'line'
        ? `<span class="stocktake-smart-qty-pill">المعدود: <b>${m.countedQuantity === null ? '—' : m.countedQuantity}</b></span>
           <button type="button" class="stocktake-smart-act-btn" data-smart-adjust="${m.lineId}" data-delta="-1" title="إنقاص 1">−1</button>
           <button type="button" class="stocktake-smart-act-btn is-primary" data-smart-adjust="${m.lineId}" data-delta="1" title="زيادة 1">+1</button>
           ${step> 1 ? `<button type="button" class="stocktake-smart-act-btn is-step" data-smart-adjust="${m.lineId}" data-delta="${step}">+${step}</button>` : ''}
           <button type="button" class="stocktake-smart-act-btn" data-smart-focus="${m.lineId}" title="الانتقال لإدخال رقم مخصص">كتابة</button>`
        : `<span class="stocktake-smart-catalog-tag">غير مدرج</span>
           <button type="button" class="stocktake-smart-act-btn is-primary" data-smart-add="${m.variantId}" data-delta="${step}">+ إدراج وعدّ (+${step})</button>
           <button type="button" class="stocktake-smart-act-btn" data-smart-add="${m.variantId}" data-delta="-1" title="إدراج فقط">+ إدراج</button>`;
      return `<div class="stocktake-smart-item ${idx === safeHighlight ? 'is-highlighted' : ''}" data-smart-idx="${idx}" role="option">
        <span class="product-avatar ${m.imageProduct?.imagePath ? 'has-image' : ''}">${thumb}</span>
        <div class="stocktake-smart-info">
          <strong class="stocktake-smart-title">${escapeHtml(m.productName)}</strong>
          <div class="stocktake-code-row">
            ${m.variantLabel ? renderStocktakeVariantChipsHtml(m.variantLabel) : ''}
            <span class="sku-code">${escapeHtml(m.sku)}</span>
            ${m.categoryName ? `<span class="stocktake-barcode-pill">${escapeHtml(m.categoryName)}</span>` : ''}
            ${!detail.session.blindHidden ? `<span class="stocktake-barcode-pill">المتوقع: ${m.expectedQuantity}</span>` : ''}
          </div>
        </div>
        <div class="stocktake-smart-actions">${actionHtml}</div>
      </div>`;
    }).join('')}
  </div>`;
}

function renderStocktakeCardsHtml(filteredLines, detail, productById, decimals, currency) {
  const session = detail.session;
  const isDraft = session.status === 'DRAFT';
  return `<div class="stocktake-cards-grid">
    ${filteredLines.map((line) => {
      const prod = productById.get(line.productId);
      const thumb = prod?.imagePath
        ? renderProductThumb(prod, escapeHtml(line.productName.slice(0, 1)))
        : escapeHtml(line.productName.slice(0, 1));
      const isLastScanned = detail.lastScannedLineId === line.id;
      const expectedText = session.blindHidden
        ? 'مخفي (أعمى)'
        : `${line.expectedQuantity} قطعة`;
      const controlsHtml = isDraft
        ? `<div class="stocktake-item-card-controls">
            <button type="button" class="stocktake-step-btn stocktake-card-step" data-step="-1" data-line-id="${line.id}" title="إنقاص 1">−1</button>
            <input type="number" min="0" step="1" class="stocktake-qty-input stocktake-card-qty" data-line-id="${line.id}" value="${line.countedQuantity === null ? '' : line.countedQuantity}" placeholder="0" aria-label="الكمية الفعلية لـ ${escapeHtml(line.productName)}">
            <button type="button" class="stocktake-step-btn stocktake-card-step" data-step="1" data-line-id="${line.id}" title="زيادة 1">+1</button>
            <button type="button" class="stocktake-step-btn stocktake-card-step" data-step="5" data-line-id="${line.id}" title="زيادة 5">+5</button>
            ${!session.blindHidden ? `<button type="button" class="stocktake-match-btn" data-line-id="${line.id}" title="مطابقة للنظام (${line.expectedQuantity})">مطابق (${line.expectedQuantity})</button>` : ''}
            ${line.countedQuantity !== null ? `<button type="button" class="stocktake-clear-btn" data-line-id="${line.id}" title="إعادة لحالة غير معدود">×</button>` : ''}
          </div>`
        : `<div class="stocktake-card-readonly-qty">العدّ الفعلي: <strong>${line.countedQuantity === null ? 'لم يُعدّ' : line.countedQuantity}</strong></div>`;

      return `<article class="stocktake-item-card ${isLastScanned ? 'is-last-scanned' : ''} ${line.needsSurplusCost ? 'is-needs-cost' : ''}" data-row-line-id="${line.id}">
        <div class="stocktake-item-card-head">
          <div class="stocktake-item-card-title">
            <span class="product-avatar ${prod?.imagePath ? 'has-image' : ''}">${thumb}</span>
            <div>
              <strong>${escapeHtml(line.productName)}</strong>
              <div class="stocktake-code-row">
                ${line.variantLabel ? renderStocktakeVariantChipsHtml(line.variantLabel) : ''}
                <span class="sku-code">${escapeHtml(line.sku)}</span>
                ${line.categoryName ? `<span class="stocktake-barcode-pill">${escapeHtml(line.categoryName)}</span>` : ''}
                ${line.scannedCount> 0 ? `<span class="stocktake-scanned-pill">مسح ×${line.scannedCount}</span>` : ''}
              </div>
            </div>
          </div>
          <div class="stocktake-var-cell">${renderStocktakeRowVarianceHtml(line, session)}</div>
        </div>
        <div class="stocktake-item-card-meta">
          <span>المتوقع بالنظام: <strong>${expectedText}</strong></span>
          <div class="stocktake-fin-td">${renderStocktakeFinancialCellHtml(line, session, decimals, currency)}</div>
        </div>
        ${controlsHtml}
        ${isDraft ? `<div>
          <input type="text" maxlength="240" class="stocktake-reason-input" data-line-id="${line.id}" value="${escapeHtml(line.reason ?? '')}" placeholder="سبب الفرق أو ملاحظة (اختياري)">
        </div>` : line.reason ? `<small class="stocktake-muted">${escapeHtml(line.reason)}</small>` : ''}
      </article>`;
    }).join('')}
  </div>`;
}

function stocktakeView() {
  const data = state.data;
  if (!state.stocktakeActive) {
    const isLoadingList = state.stocktakeListStoreId !== data.selectedStoreId;
    const sessions = state.stocktakeList ?? [];
    const openDrafts = sessions.filter((s) => s.status === 'DRAFT');
    const categoriesOptions = (data.categories ?? []).map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');

    const sessionsRows = sessions.map((s) => {
      const meta = stocktakeStatusMeta(s.status);
      const pct = s.totalLines> 0 ? Math.round((s.countedLines / s.totalLines) * 100) : 0;
      const varianceLabel = s.blindHidden
        ? '<span class="stocktake-muted">مخفي (أعمى)</span>'
        : s.totalVarianceQty> 0
          ? `<span class="stocktake-text-surplus">+${s.totalVarianceQty}</span>`
          : s.totalVarianceQty < 0
            ? `<span class="stocktake-text-shortage">${s.totalVarianceQty}</span>`
            : '<span>0</span>';
      const costImpactLabel = s.blindHidden ? '—' : signedMoneyText(s.netVarianceCost);
      return `<tr>
        <td><strong class="sku-code">${escapeHtml(s.sessionNumber)}</strong></td>
        <td><strong>${escapeHtml(s.title)}</strong>${s.createdByName ? `<br><small class="stocktake-muted">أنشئ بواسطة: ${escapeHtml(s.createdByName)}</small>` : ''}</td>
        <td><span class="model-chip">${escapeHtml(stocktakeScopeLabel(s.scope, s.categoryName))}</span>${s.blindMode ? ' <span class="stocktake-blind-chip">أعمى</span>' : ''}</td>
        <td><div class="stocktake-mini-progress"><span>${s.countedLines} / ${s.totalLines} (${pct}%)</span><div class="stocktake-mini-track"><i style="width:${pct}%"></i></div></div></td>
        <td style="text-align:center;">${varianceLabel}</td>
        <td><strong>${costImpactLabel}</strong></td>
        <td><span class="status-pill ${meta.cls}">${meta.label}</span></td>
        <td>${escapeHtml(formatDateTime(s.committedAt || s.createdAt))}</td>
        <td>
          <div class="stocktake-row-actions">
            <button type="button" class="button ${s.status === 'DRAFT' ? 'button-primary' : 'button-secondary'} button-sm stocktake-open-btn" data-session-id="${s.id}">${s.status === 'DRAFT' ? 'متابعة العدّ' : 'عرض التقرير'}</button>
            <a class="button button-secondary button-sm" href="/api/stocktakes/${s.id}/export.csv" download>إكسيل</a>
          </div>
        </td>
      </tr>`;
    }).join('');

    return `<div class="page-heading-row">
      <div><p class="page-lead">جرد المخزون بالبحث اليدوي أو بالباركود، مع حفظ تلقائي ومطابقة فورية.</p></div>
    </div>
    ${openDrafts.length ? `<div class="stocktake-draft-banner">
      <div class="stocktake-draft-banner-copy">
        <strong>لديك مسودة جرد مفتوحة الآن: ${escapeHtml(openDrafts[0].sessionNumber)} — ${escapeHtml(openDrafts[0].title)}</strong>
        <span>تم عدّ ${openDrafts[0].countedLines} من أصل ${openDrafts[0].totalLines} صنف · آخر تحديث ${escapeHtml(formatDateTime(openDrafts[0].updatedAt))}</span>
      </div>
      <button type="button" class="button button-primary stocktake-open-btn" data-session-id="${openDrafts[0].id}">استكمال العدّ الآن</button>
    </div>` : ''}
    <section class="panel">
      <div class="panel-heading"><div><h3>بدء جلسة جرد جديدة</h3><p>اختر نطاق الجرد وابدأ بمسح الباركود أو الإدخال المباشر للكميات الفعلية.</p></div></div>
      <form id="stocktake-create-form" class="stocktake-create-form">
        <div class="stocktake-form-top">
          <label>عنوان الجرد (اختياري)
            <input name="title" maxlength="120" placeholder="مثال: جرد نهاية الشهر / جرد قسم التيشيرتات">
          </label>
          <label>ملاحظات الجرد (اختياري)
            <input name="notes" maxlength="500" placeholder="اسم المراجع أو تعليمات الفريق">
          </label>
        </div>
        <div class="stocktake-scope-grid">
          <label class="stocktake-scope-card is-selected">
            <input type="radio" name="scope" value="FULL" checked>
            <strong>جرد شامل للموجود بالمحل</strong>
            <small>يجلب الأصناف المتوفرة برصيد أكبر من صفر فقط (ويستبعد الأصناف المنتهية صفر).</small>
          </label>
          <label class="stocktake-scope-card">
            <input type="radio" name="scope" value="CATEGORY">
            <strong>جرد تصنيف محدد</strong>
            <small>جرد قسم معين فقط (دوري / أسبوعي) بدون تعطيل المحل.</small>
          </label>
        </div>
        <div id="stocktake-category-wrap" class="stocktake-category-wrap" hidden>
          <label>اختر التصنيف المطلوب جرده
            <select name="categoryId">
              <option value="">— اختر التصنيف —</option>
              ${categoriesOptions}
            </select>
          </label>
        </div>
        <div class="stocktake-toggles-row">
          <label class="stocktake-checkbox-pill">
            <input type="checkbox" name="blindMode">
            <span><strong>وضع الجرد الأعمى</strong><small>يُخفي رصيد النظام أثناء العدّ لمنع التخمين حتى لحظة المراجعة.</small></span>
          </label>
          <label class="stocktake-checkbox-pill" id="stocktake-zero-wrap">
            <input type="checkbox" name="includeZeroStock">
            <span><strong>تضمين الأصناف المنتهية (رصيدها صفر)</strong><small>اختياري: فعّله فقط إذا أردت إظهار أصناف رصيدها صفر على النظام.</small></span>
          </label>
        </div>
        <div class="stocktake-form-actions">
          <button type="submit" class="button button-primary">${icon('scan', 16)} بدء جلسة الجرد الآن</button>
        </div>
      </form>
    </section>
    <section class="panel">
      <div class="panel-heading"><div><h3>سجل جلسات الجرد بالفرع</h3><p>يمكنك استكمال أي مسودة مفتوحة أو استعراض وتصدير تقارير الجرد المعتمدة.</p></div></div>
      ${state.stocktakeListError ? renderInlineErrorState(state.stocktakeListError, 'data-retry-stocktake-list') : (isLoadingList ? renderTableSkeleton(5) : sessions.length ? `<div class="table-scroll"><table><thead><tr><th>الكود</th><th>العنوان</th><th class="col-secondary">النطاق</th><th>التقدم</th><th class="num">صافي الفرق</th><th class="table-total">أثر التكلفة</th><th>الحالة</th><th class="col-secondary">التاريخ</th><th>الإجراءات</th></tr></thead><tbody>${sessionsRows}</tbody></table></div>` : '<div class="state-block"><strong>لا توجد جلسات جرد بعد</strong><p>ابدأ جلسة جرد لمطابقة الرصيد الفعلي على الرف مع رصيد النظام.</p></div>')}
    </section>`;
  }

  const detail = state.stocktakeActive;
  const session = detail.session;
  const lines = detail.lines ?? [];
  const isDraft = session.status === 'DRAFT';
  const currency = session.currency || data.company.currency || 'EGP';
  const decimals = currencyDecimals(currency);
  const statusMeta = stocktakeStatusMeta(session.status);
  const pct = session.totalLines> 0 ? Math.round((session.countedLines / session.totalLines) * 100) : 0;
  const filteredLines = lines.filter((l) => stocktakeLineMatchesFilter(l, session, state.stocktakeTab, state.stocktakeQuery, state.stocktakeCategory));

  const categoryMap = new Map();
  for (const l of lines) {
    if (l.categoryId && l.categoryName) categoryMap.set(l.categoryId, l.categoryName);
  }
  const catFilterOptions = [...categoryMap.entries()].map(([id, name]) => `<option value="${id}" ${state.stocktakeCategory === id ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('');

  const addableVariants = isDraft ? collectEligibleStocktakeVariants(detail) : [];
  const productById = buildStocktakeProductMap();

  const dirtyCount = Object.keys(state.stocktakeDirtyMap ?? {}).length;
  const saveBadge = state.stocktakeSaving
    ? '<span class="stocktake-save-pill is-saving">جاري الحفظ...</span>'
    : dirtyCount> 0
      ? '<span class="stocktake-save-pill is-dirty">تعديلات بانتظار الحفظ</span>'
      : state.stocktakeLastSavedAt
        ? `<span class="stocktake-save-pill is-saved">محفوظ تلقائيًا</span>`
        : '';

  const rowsHtml = filteredLines.map((line) => {
    const isLastScanned = detail.lastScannedLineId === line.id;
    const expectedCell = session.blindHidden
      ? '<span class="stocktake-blind-tag">مخفي</span>'
      : `<div class="stocktake-expected-cell"><strong>${line.expectedQuantity}</strong>${line.stockMovedSinceSnapshot ? `<small class="stocktake-moved-tag" title="تغير الرصيد من ${line.snapshotExpectedQuantity} إلى ${line.liveQuantity} بسبب حركة بيع أو توريد">بدأت من ${line.snapshotExpectedQuantity} ↺ ${line.liveQuantity}</small>` : ''}</div>`;

    const countControl = isDraft
      ? `<div class="stocktake-count-controls">
          <button type="button" class="stocktake-step-btn" data-step="-1" data-line-id="${line.id}" title="إنقاص 1">−</button>
          <input type="number" min="0" step="1" class="stocktake-qty-input" data-line-id="${line.id}" value="${line.countedQuantity === null ? '' : line.countedQuantity}" placeholder="—" aria-label="الكمية الفعلية لـ ${escapeHtml(line.productName)}">
          <button type="button" class="stocktake-step-btn" data-step="1" data-line-id="${line.id}" title="زيادة 1">+</button>
          ${!session.blindHidden ? `<button type="button" class="stocktake-match-btn" data-line-id="${line.id}" title="اعتماد مطابق للنظام (${line.expectedQuantity})">مطابق</button>` : ''}
          ${line.countedQuantity !== null ? `<button type="button" class="stocktake-clear-btn" data-line-id="${line.id}" title="إعادة لحالة غير معدود">×</button>` : ''}
        </div>`
      : `<strong>${line.countedQuantity === null ? 'لم يُعدّ' : line.countedQuantity}</strong>`;

    const reasonCell = isDraft
      ? `<input type="text" maxlength="240" class="stocktake-reason-input" data-line-id="${line.id}" value="${escapeHtml(line.reason ?? '')}" placeholder="سبب الفرق أو ملاحظة">`
      : `<small>${escapeHtml(line.reason || '—')}</small>`;

    return `<tr class="${isLastScanned ? 'is-last-scanned' : ''} ${line.needsSurplusCost ? 'is-needs-cost' : ''}" data-row-line-id="${line.id}">
      <td>
        <div class="stocktake-product-cell">
          <strong>${escapeHtml(line.productName)}</strong>
          <div class="stocktake-code-row">
            ${line.variantLabel ? renderStocktakeVariantChipsHtml(line.variantLabel) : ''}
            <span class="sku-code">${escapeHtml(line.sku)}</span>
            ${line.barcode ? `<span class="stocktake-barcode-pill">${escapeHtml(line.barcode)}</span>` : ''}
            ${line.scannedCount> 0 ? `<span class="stocktake-scanned-pill">مسح ×${line.scannedCount}</span>` : ''}
          </div>
        </div>
      </td>
      <td>${escapeHtml(line.categoryName || '—')}</td>
      <td style="text-align:center;">${expectedCell}</td>
      <td>${countControl}</td>
      <td class="stocktake-var-cell" style="text-align:center;">${renderStocktakeRowVarianceHtml(line, session)}</td>
      <td class="stocktake-fin-td">${renderStocktakeFinancialCellHtml(line, session, decimals, currency)}</td>
      <td>${reasonCell}</td>
    </tr>`;
  }).join('');

  return `<div class="stocktake-workspace-header">
      <div class="stocktake-header-title">
        <button type="button" class="button button-secondary button-sm" id="stocktake-back-btn">${icon('arrow-back', 15)} سجل الجرد</button>
        <div>
          <div class="stocktake-title-line">
            <span class="sku-code">${escapeHtml(session.sessionNumber)}</span>
            <h3>${escapeHtml(session.title)}</h3>
            <span class="status-pill ${statusMeta.cls}">${statusMeta.label}</span>
            ${session.blindMode ? '<span class="stocktake-blind-chip">وضع الجرد الأعمى</span>' : ''}
            ${saveBadge}
          </div>
          <small class="stocktake-muted">${escapeHtml(stocktakeScopeLabel(session.scope, session.categoryName))} · تاريخ البدء ${escapeHtml(formatDateTime(session.createdAt))}${session.committedAt ? ` · تاريخ الاعتماد ${escapeHtml(formatDateTime(session.committedAt))}` : ''}</small>
        </div>
      </div>
      <div class="stocktake-header-actions">
        ${isDraft ? `
          <button type="button" class="button button-secondary button-sm" id="stocktake-toggle-blind-btn">${session.blindMode ? 'إيقاف الجرد الأعمى وإظهار المتوقع' : 'تفعيل الجرد الأعمى'}</button>
          <button type="button" class="button button-secondary button-sm" id="stocktake-mark-exact-btn">مطابقة المتبقي للنظام</button>
          <button type="button" class="button button-secondary button-sm" id="stocktake-save-draft-btn">حفظ المسودة</button>
        ` : ''}
        <button type="button" class="button button-secondary button-sm" id="stocktake-print-btn">${isDraft ? 'طباعة كشف للعدّ' : 'طباعة التقرير'}</button>
        <a class="button button-secondary button-sm" href="/api/stocktakes/${session.id}/export.csv" download>تصدير إكسيل</a>
        ${isDraft ? `
          <button type="button" class="button button-danger button-sm" id="stocktake-cancel-btn">إلغاء المسودة</button>
          <button type="button" class="button button-primary" id="stocktake-commit-btn">مراجعة واعتماد الجرد النهائي</button>
        ` : ''}
      </div>
    </div>

    <div class="stocktake-kpi-grid" id="stocktake-kpis-bar">
      <article class="kpi-card">
        <div class="kpi-head"><span>تقدم الجرد الفعلي</span><strong>${pct}%</strong></div>
        <div class="kpi-value" id="stk-kpi-progress">${session.countedLines} / ${session.totalLines}</div>
        <div class="stocktake-progress-track"><i id="stk-progress-fill" style="width:${pct}%"></i></div>
        <small class="kpi-note">المتبقي بدون عدّ: <strong id="stk-kpi-uncounted">${session.uncountedLines}</strong> صنف</small>
      </article>
      <article class="kpi-card">
        <div class="kpi-head"><span>أصناف متطابقة تمامًا</span></div>
        <div class="kpi-value" id="stk-kpi-matched">${session.blindHidden ? 'مخفي' : session.matchedLines}</div>
        <small class="kpi-note">${session.blindHidden ? 'مخفي أثناء وضع الجرد الأعمى' : (Number(session.skippedLines ?? 0) > 0 ? `الفعلي مطابق للرصيد الدفتري · تم تخطيها بدون عدّ: ${session.skippedLines}` : 'الفعلي مطابق للرصيد الدفتري 100%')}</small>
      </article>
      <article class="kpi-card">
        <div class="kpi-head"><span>أصناف بها فروقات</span></div>
        <div class="kpi-value" id="stk-kpi-discrepancy">${session.blindHidden ? 'مخفي' : session.discrepancyLines}</div>
        <small class="kpi-note" id="stk-kpi-discrepancy-sub">${session.blindHidden ? 'تظهر عند المراجعة' : `زيادة: +${session.surplusQty ?? 0} قطعة · عجز: -${session.shortageQty ?? 0} قطعة`}</small>
      </article>
      <article class="kpi-card">
        <div class="kpi-head"><span>صافي الأثر المالي (التكلفة)</span></div>
        <div class="kpi-value" id="stk-kpi-netcost">${session.blindHidden ? 'عند المراجعة' : signedMoneyText(session.netVarianceCost)}</div>
        <small class="kpi-note" id="stk-kpi-cost-sub">${session.blindHidden ? 'لحماية دقة العد الأعمى' : `أثر البيع: ${signedMoneyText(session.netVarianceRetail)}`}</small>
      </article>
    </div>

    ${isDraft && session.movedLinesCount> 0 ? `<div class="stocktake-info-strip">
      <strong>تنبيه حركة مخزون أثناء الجرد:</strong>
      <span>تم تحديث الرصيد الحي لعدد <strong>${session.movedLinesCount}</strong> صنف نتيجة عمليات بيع أو توريد بعد فتح المسودة. تتم مطابقة الاعتماد تلقائيًا على الرصيد الحي الحالي لضمان سلامة المخزون.</span>
    </div>` : ''}

    ${isDraft ? `<section class="panel stocktake-scanner-panel">
      <div class="stocktake-mode-bar">
        <div class="stocktake-mode-switch" role="group" aria-label="طريقة الجرد">
          <button type="button" class="stocktake-mode-btn ${state.stocktakeNoScanner ? 'is-active' : ''}" data-stk-input-mode="manual">بدون اسكانر (بحث بالاسم وعدّ سريع)</button>
          <button type="button" class="stocktake-mode-btn ${!state.stocktakeNoScanner ? 'is-active' : ''}" data-stk-input-mode="scanner">باستخدام جهاز اسكانر باركود</button>
        </div>
        <span class="stocktake-mode-tip">${state.stocktakeNoScanner ? 'اكتب جزءاً من اسم المنتج أو اللون أو المقاس أو الكود، واضغط +1 / +5 أو Enter للعدّ مباشرة.' : 'ثبّت المؤشر في الخانة وابدأ بمسح الباركود متواصلاً أو اكتب الكود واضغط Enter.'}</span>
      </div>
      <form id="stocktake-scan-form" class="stocktake-scanner-row">
        <div class="stocktake-scan-wrap">
          <div class="stocktake-scan-field">
            ${icon(state.stocktakeNoScanner ? 'search' : 'scan', 19)}
            <input id="stocktake-scan-input" autocomplete="off" value="${escapeHtml(state.stocktakeSmartQuery ?? '')}" placeholder="${state.stocktakeNoScanner ? 'ابحث باسم المنتج أو اللون أو المقاس أو الكود للعدّ السريع بدون اسكانر...' : 'ضع المؤشر هنا وامسح الباركود أو اكتب الكود ثم اضغط Enter...'}" />
          </div>
          <div id="stocktake-smart-results" class="stocktake-smart-results" ${(state.stocktakeSmartOpen && (state.stocktakeNoScanner || String(state.stocktakeSmartQuery ?? '').trim())) ? '' : 'hidden'}>${renderStocktakeSmartDropdownHtml(state.stocktakeSmartQuery, detail)}</div>
        </div>
        <div class="stocktake-step-selector" aria-label="كمية العدّ بالضغطة">
          <span>لكل ضغطة:</span>
          ${[1, 5, 12].map((n) => `<button type="button" class="stocktake-step-chip ${state.stocktakeScanStep === n ? 'is-active' : ''}" data-scan-step="${n}">+${n}</button>`).join('')}
          <input type="number" id="stocktake-scan-step-input" min="1" max="9999" value="${state.stocktakeScanStep}" aria-label="كمية العد المخصصة" />
        </div>
        <button type="submit" class="button button-primary button-sm">${state.stocktakeNoScanner ? `عدّ المختار (+${state.stocktakeScanStep || 1})` : 'تسجيل المسح'}</button>
      </form>
      <div class="stocktake-quickadd-row">
        <label class="stocktake-quickadd-picker">
          <span>إدراج صنف من القائمة:</span>
          <select id="stocktake-add-variant-select">
            <option value="">— اختر صنفًا لإدراجه —</option>
            ${addableVariants.map((o) => `<option value="${o.variantId}">${escapeHtml(o.label)}</option>`).join('')}
          </select>
        </label>
        <button type="button" class="button button-secondary button-sm" id="stocktake-add-variant-btn">+ إدراج الصنف</button>
      </div>
      ${state.stocktakeLastScans.length ? `<div class="stocktake-recent-scans">
        <span class="stocktake-muted">${state.stocktakeNoScanner ? 'آخر الأصناف المعدودة:' : 'آخر عمليات المسح:'}</span>
        ${state.stocktakeLastScans.map((scan) => `<div class="stocktake-recent-pill">
          <strong>${escapeHtml(scan.productName)}</strong>
          <span>المعدود: <b>${scan.countedQuantity}</b></span>
          <button type="button" data-quick-scan-id="${scan.lineId}" data-quick-delta="-1">−1</button>
          <button type="button" data-quick-scan-id="${scan.lineId}" data-quick-delta="1">+1</button>
        </div>`).join('')}
      </div>` : ''}
    </section>` : ''}

    <section class="panel">
      <div class="panel-heading stocktake-table-toolbar">
        <div class="stocktake-filter-tabs">
          <button type="button" class="att-tab-btn ${state.stocktakeTab === 'ALL' ? 'is-active' : ''}" data-stk-tab="ALL">الكل (${lines.length})</button>
          <button type="button" class="att-tab-btn ${state.stocktakeTab === 'UNCOUNTED' ? 'is-active' : ''}" data-stk-tab="UNCOUNTED">لم يُعدّ بعد (${session.uncountedLines})</button>
          <button type="button" class="att-tab-btn ${state.stocktakeTab === 'VARIANCE' ? 'is-active' : ''}" data-stk-tab="VARIANCE" ${session.blindHidden ? 'disabled title="مخفي في الجرد الأعمى"' : ''}>به فرق (${session.blindHidden ? '—' : session.discrepancyLines})</button>
          <button type="button" class="att-tab-btn ${state.stocktakeTab === 'MATCHED' ? 'is-active' : ''}" data-stk-tab="MATCHED" ${session.blindHidden ? 'disabled title="مخفي في الجرد الأعمى"' : ''}>متطابق (${session.blindHidden ? '—' : session.matchedLines})</button>
        </div>
        <div class="stocktake-table-search-group">
          <div class="stocktake-view-switch" role="group" aria-label="طريقة عرض الأصناف">
            <button type="button" class="stocktake-view-btn ${state.stocktakeViewMode === 'table' ? 'is-active' : ''}" data-stk-view="table">جدول تفصيلي</button>
            <button type="button" class="stocktake-view-btn ${state.stocktakeViewMode === 'cards' ? 'is-active' : ''}" data-stk-view="cards">بطاقات سريعة</button>
          </div>
          <select id="stocktake-category-filter">
            <option value="">كل التصنيفات</option>
            ${catFilterOptions}
          </select>
          <label class="table-search">${icon('search', 17)}<input id="stocktake-line-search" placeholder="ابحث باسم الصنف أو الكود أو الباركود..." value="${escapeHtml(state.stocktakeQuery)}"></label>
        </div>
      </div>
      ${filteredLines.length ? (state.stocktakeViewMode === 'cards'
        ? renderStocktakeCardsHtml(filteredLines, detail, productById, decimals, currency)
        : `<div class="table-scroll">
        <table class="stocktake-lines-table">
          <thead>
            <tr>
              <th>الصنف والكود</th>
              <th>التصنيف</th>
              <th style="text-align:center;">المتوقع (النظام)</th>
              <th>العدّ الفعلي</th>
              <th style="text-align:center;">الفرق</th>
              <th>الأثر المالي</th>
              <th>ملاحظة / السبب</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`) : '<div class="empty-row">لا توجد أصناف مطابقة للفلتر الحالي داخل جلسة الجرد.</div>'}
    </section>`;
}

async function loadStocktakeSessions() {
  const storeId = state.data?.selectedStoreId;
  if (!storeId) return;
  try {
    const result = await api(`/api/stocktakes?storeId=${encodeURIComponent(storeId)}`);
    state.stocktakeList = result.sessions ?? [];
    state.stocktakeListStoreId = storeId;
    state.stocktakeListError = null;
    if (state.page === 'stocktake' && !state.stocktakeActive) render();
  } catch (error) {
    state.stocktakeListError = error?.message || 'تعذر تحميل سجل جلسات الجرد';
    state.stocktakeListStoreId = storeId;
    toast(error.message, 'error');
    if (state.page === 'stocktake' && !state.stocktakeActive) render();
  }
}

async function flushStocktakeDirtyLines(sessionId, { rerender = false } = {}) {
  if (stocktakeFlushTimer) {
    clearTimeout(stocktakeFlushTimer);
    stocktakeFlushTimer = null;
  }
  const dirtyEntries = Object.entries(state.stocktakeDirtyMap ?? {});
  if (!dirtyEntries.length || !sessionId) return;
  const payloadLines = dirtyEntries.map(([lineId, patch]) => ({ lineId, ...patch }));
  state.stocktakeDirtyMap = {};
  state.stocktakeSaving = true;
  const savePillWrap = document.querySelector('.stocktake-save-pill');
  if (savePillWrap) { savePillWrap.className = 'stocktake-save-pill is-saving'; savePillWrap.textContent = 'جاري الحفظ...'; }
  try {
    const detail = await api(`/api/stocktakes/${sessionId}/lines`, {
      method: 'PATCH',
      skipConfirm: true,
      body: JSON.stringify({ lines: payloadLines }),
    });
    state.stocktakeSaving = false;
    state.stocktakeLastSavedAt = new Date().toISOString();
    state.stocktakeActive = detail;
    state.stocktakeListStoreId = null;
    if (rerender) render();
    else syncStocktakeDomSummaryAndSavedPill();
  } catch (error) {
    state.stocktakeSaving = false;
    for (const item of payloadLines) {
      const { lineId, ...rest } = item;
      state.stocktakeDirtyMap[lineId] = { ...rest, ...(state.stocktakeDirtyMap[lineId] ?? {}) };
    }
    toast(error.message, 'error');
  }
}

function syncStocktakeDomSummaryAndSavedPill() {
  const detail = state.stocktakeActive;
  if (!detail) return;
  const session = detail.session;
  const lines = detail.lines ?? [];
  const counted = lines.filter((l) => l.countedQuantity !== null).length;
  const uncounted = Math.max(0, lines.length - counted);
  const pct = lines.length> 0 ? Math.round((counted / lines.length) * 100) : 0;

  let matched = 0;
  let discrepancy = 0;
  let surplusQty = 0;
  let shortageQty = 0;
  const currency = session.currency || state.data.company.currency || 'EGP';
  const decimals = currencyDecimals(currency);
  let surplusCostMinor = 0n;
  let shortageCostMinor = 0n;
  let netRetailMinor = 0n;

  for (const l of lines) {
    if (l.countedQuantity === null) continue;
    if (session.blindHidden) continue;
    const expected = Number(l.expectedQuantity ?? 0);
    const diff = l.countedQuantity - expected;
    l.varianceQty = diff;
    const wac = BigInt(l.overrideUnitCost?.amount ?? l.unitWac?.amount ?? '0');
    const shortWac = BigInt(l.unitWac?.amount ?? '0');
    const unitRetail = BigInt(l.retailPrice?.amount ?? '0');
    const varCost = diff> 0 ? BigInt(diff) * wac : BigInt(diff) * shortWac;
    const varRetail = BigInt(diff) * unitRetail;
    l.varianceCost = { amount: varCost.toString(), currency, decimals };
    l.varianceRetail = { amount: varRetail.toString(), currency, decimals };
    l.needsSurplusCost = session.status === 'DRAFT' && diff> 0 && BigInt(l.unitWac?.amount ?? '0') <= 0n && !l.overrideUnitCost;
    if (diff === 0) matched += 1;
    else {
      discrepancy += 1;
      if (diff> 0) { surplusQty += diff; surplusCostMinor += varCost; }
      else { shortageQty += -diff; shortageCostMinor += -varCost; }
      netRetailMinor += varRetail;
    }
  }

  const netCostMinor = surplusCostMinor - shortageCostMinor;
  session.countedLines = counted;
  session.uncountedLines = uncounted;
  if (!session.blindHidden) {
    session.matchedLines = matched;
    session.discrepancyLines = discrepancy;
    session.surplusQty = surplusQty;
    session.shortageQty = shortageQty;
    session.netVarianceCost = { amount: netCostMinor.toString(), currency, decimals };
    session.netVarianceRetail = { amount: netRetailMinor.toString(), currency, decimals };
  }

  const progEl = document.querySelector('#stk-kpi-progress');
  const fillEl = document.querySelector('#stk-progress-fill');
  const uncountedEl = document.querySelector('#stk-kpi-uncounted');
  const matchedEl = document.querySelector('#stk-kpi-matched');
  const discEl = document.querySelector('#stk-kpi-discrepancy');
  const discSubEl = document.querySelector('#stk-kpi-discrepancy-sub');
  const netCostEl = document.querySelector('#stk-kpi-netcost');
  const costSubEl = document.querySelector('#stk-kpi-cost-sub');
  if (progEl) progEl.textContent = `${counted} / ${lines.length}`;
  if (fillEl) fillEl.style.width = `${pct}%`;
  if (uncountedEl) uncountedEl.textContent = String(uncounted);
  if (matchedEl) matchedEl.textContent = session.blindHidden ? 'مخفي' : String(matched);
  if (discEl) discEl.textContent = session.blindHidden ? 'مخفي' : String(discrepancy);
  if (discSubEl && !session.blindHidden) discSubEl.textContent = `زيادة: +${surplusQty} قطعة · عجز: -${shortageQty} قطعة`;
  if (netCostEl) netCostEl.textContent = session.blindHidden ? 'عند المراجعة' : signedMoneyText(session.netVarianceCost);
  if (costSubEl && !session.blindHidden) costSubEl.textContent = `أثر البيع: ${signedMoneyText(session.netVarianceRetail)}`;

  const tabAll = document.querySelector('[data-stk-tab="ALL"]');
  const tabUncounted = document.querySelector('[data-stk-tab="UNCOUNTED"]');
  const tabVar = document.querySelector('[data-stk-tab="VARIANCE"]');
  const tabMatch = document.querySelector('[data-stk-tab="MATCHED"]');
  if (tabAll) tabAll.textContent = `الكل (${lines.length})`;
  if (tabUncounted) tabUncounted.textContent = `لم يُعدّ بعد (${uncounted})`;
  if (tabVar) tabVar.textContent = `به فرق (${session.blindHidden ? '—' : discrepancy})`;
  if (tabMatch) tabMatch.textContent = `متطابق (${session.blindHidden ? '—' : matched})`;

  const savePill = document.querySelector('.stocktake-save-pill');
  if (savePill) {
    const dirtyCount = Object.keys(state.stocktakeDirtyMap ?? {}).length;
    if (dirtyCount> 0) {
      savePill.className = 'stocktake-save-pill is-dirty';
      savePill.textContent = 'تعديلات بانتظار الحفظ';
    } else {
      savePill.className = 'stocktake-save-pill is-saved';
      savePill.textContent = 'محفوظ تلقائيًا';
    }
  }
}

async function applyStocktakeDeltaUpdate(sessionId, lineId, delta, { clearSmart = false, refocusScan = false, recordScan = true } = {}) {
  const line = (state.stocktakeActive?.lines ?? []).find((l) => l.id === lineId);
  if (!line) return;
  const nextQty = Math.max(0, Number(line.countedQuantity ?? 0) + delta);
  await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
  try {
    const updated = await api(`/api/stocktakes/${sessionId}/lines`, {
      method: 'PATCH',
      skipConfirm: true,
      body: JSON.stringify({ lines: [{ lineId, countedQuantity: nextQty }] }),
    });
    updated.lastScannedLineId = lineId;
    state.stocktakeActive = updated;
    state.stocktakeListStoreId = null;
    if (recordScan) {
      const updatedLine = (updated.lines ?? []).find((l) => l.id === lineId);
      recordStocktakeLastScan(updatedLine);
    }
    if (clearSmart) {
      state.stocktakeSmartQuery = '';
      state.stocktakeSmartHighlight = 0;
      state.stocktakeSmartOpen = false;
    }
    render();
    if (refocusScan) document.querySelector('#stocktake-scan-input')?.focus();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function applyStocktakeCatalogPick(sessionId, variantId, addDelta, { clearSmart = true, refocusScan = true } = {}) {
  await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
  try {
    const payload = addDelta !== undefined && addDelta>= 0
      ? { addVariantId: variantId, addDelta }
      : { addVariantId: variantId };
    const updated = await api(`/api/stocktakes/${sessionId}/lines`, {
      method: 'PATCH',
      skipConfirm: true,
      body: JSON.stringify(payload),
    });
    state.stocktakeActive = updated;
    state.stocktakeListStoreId = null;
    if (updated.lastScannedLineId && addDelta !== undefined && addDelta> 0) {
      const addedLine = (updated.lines ?? []).find((l) => l.id === updated.lastScannedLineId);
      recordStocktakeLastScan(addedLine);
    }
    if (clearSmart) {
      state.stocktakeSmartQuery = '';
      state.stocktakeSmartHighlight = 0;
      state.stocktakeSmartOpen = false;
    }
    render();
    if (addDelta === undefined) toast('تم إدراج الصنف في كشف الجرد');
    if (refocusScan) document.querySelector('#stocktake-scan-input')?.focus();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function performStocktakeBarcodeScan(sessionId, scanCode, delta) {
  const code = String(scanCode ?? '').trim();
  if (!code) return;
  await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
  try {
    const detail = await api(`/api/stocktakes/${sessionId}/lines`, {
      method: 'PATCH',
      skipConfirm: true,
      body: JSON.stringify({ scanCode: code, delta }),
    });
    state.stocktakeActive = detail;
    state.stocktakeListStoreId = null;
    state.stocktakeSmartQuery = '';
    state.stocktakeSmartHighlight = 0;
    state.stocktakeSmartOpen = false;
    if (detail.lastScannedLineId) {
      const scannedLine = (detail.lines ?? []).find((l) => l.id === detail.lastScannedLineId);
      recordStocktakeLastScan(scannedLine);
    }
    if (!state.stocktakeNoScanner) playStocktakeBeep(true);
    render();
    const scanInput = document.querySelector('#stocktake-scan-input');
    if (scanInput) {
      scanInput.value = '';
      scanInput.focus();
    }
  } catch (error) {
    if (!state.stocktakeNoScanner) playStocktakeBeep(false);
    toast(error.message, 'error');
    const scanInput = document.querySelector('#stocktake-scan-input');
    if (scanInput) { scanInput.focus(); scanInput.select(); }
  }
}

async function showStocktakeCommitModal(sessionId) {
  await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
  let reviewDetail;
  try {
    reviewDetail = await api(`/api/stocktakes/${sessionId}?review=1`);
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  const s = reviewDetail.session;
  if (s.missingCostCount> 0) {
    const names = (reviewDetail.lines ?? []).filter((l) => l.needsSurplusCost).slice(0, 5).map((l) => l.productName).join('، ');
    toast(`حدّد تكلفة الوحدة للأصناف التي بها زيادة وتكلفتها صفر قبل الاعتماد: ${names}`, 'error');
    if (s.blindMode) {
      state.stocktakeActive = reviewDetail;
      render();
    }
    return;
  }
  const root = getModalRoot();
  const canSkipUncounted = s.countedLines> 0;
  const defaultStrategy = canSkipUncounted ? 'SKIP_UNCOUNTED' : 'ZERO_UNCOUNTED';
  root.innerHTML = `<div class="modal-backdrop">
    <section class="modal-card stocktake-commit-modal" role="dialog" aria-modal="true">
      <div class="modal-heading">
        <div>
          <h3>مراجعة واعتماد الجرد النهائي (${escapeHtml(s.sessionNumber)})</h3>
          <p>${escapeHtml(s.title)}</p>
        </div>
        <button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button>
      </div>
      <div class="stocktake-review-summary">
        <div class="stocktake-review-box"><span>الأصناف المعدودة</span><strong>${s.countedLines} من ${s.totalLines}</strong></div>
        <div class="stocktake-review-box"><span>الأصناف المتطابقة</span><strong>${s.matchedLines}</strong></div>
        <div class="stocktake-review-box is-surplus"><span>إجمالي الزيادة</span><strong>+${s.surplusQty ?? 0} قطعة (${money(s.totalSurplusCost)})</strong></div>
        <div class="stocktake-review-box is-shortage"><span>إجمالي العجز</span><strong>-${s.shortageQty ?? 0} قطعة (${money(s.totalShortageCost)})</strong></div>
        <div class="stocktake-review-box is-net"><span>صافي أثر التكلفة</span><strong>${signedMoneyText(s.netVarianceCost)}</strong></div>
        <div class="stocktake-review-box"><span>صافي أثر البيع</span><strong>${signedMoneyText(s.netVarianceRetail)}</strong></div>
      </div>
      ${s.movedLinesCount> 0 ? `<div class="stocktake-info-strip"><strong>ملاحظة:</strong> عدد ${s.movedLinesCount} صنف تحرك رصيده أثناء فترة الجرد، وتم احتساب الفروقات أعلاه بناءً على الرصيد الحي الآن.</div>` : ''}
      <form id="stocktake-commit-form" class="stocktake-commit-form">
        ${s.uncountedLines> 0 ? `<div class="stocktake-strategy-group">
          <strong>يوجد ${s.uncountedLines} صنف لم يُعدّ بعد — كيف تتعامل معها عند الاعتماد؟</strong>
          <label class="stocktake-strategy-option ${!canSkipUncounted ? 'is-disabled' : ''}">
            <input type="radio" name="uncountedStrategy" value="SKIP_UNCOUNTED" ${defaultStrategy === 'SKIP_UNCOUNTED' ? 'checked' : ''} ${!canSkipUncounted ? 'disabled' : ''}>
            <span><strong>تخطي الأصناف غير المعدودة (الأكثر أمانًا)</strong><small>تبقى أرصدتها الحالية كما هي في المخزون دون تعديل.</small></span>
          </label>
          <label class="stocktake-strategy-option">
            <input type="radio" name="uncountedStrategy" value="ZERO_UNCOUNTED" ${defaultStrategy === 'ZERO_UNCOUNTED' ? 'checked' : ''}>
            <span><strong>اعتبار الأصناف غير المعدودة صفرًا على الرف</strong><small>يُصفّر النظام رصيد ${s.uncountedLines} صنف باعتبارها غير موجودة فعليًا.</small></span>
          </label>
        </div>` : `<input type="hidden" name="uncountedStrategy" value="SKIP_UNCOUNTED">`}
        <label>ملاحظة الاعتماد النهائي (اختياري)
          <input name="notes" maxlength="500" value="${escapeHtml(s.notes ?? '')}" placeholder="اعتماد مدير المتجر بعد المراجعة">
        </label>
        <div class="modal-actions">
          <button type="button" class="button button-secondary" data-close-modal>تراجع لمزيد من المراجعة</button>
          <button type="submit" class="button button-primary">تأكيد الاعتماد وترحيل المخزون والقيود</button>
        </div>
      </form>
    </section>
  </div>`;
  root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));
  root.querySelector('#stocktake-commit-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    const fd = new FormData(form);
    try {
      const committed = await api(`/api/stocktakes/${sessionId}/commit`, {
        method: 'POST',
        skipConfirm: true,
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          uncountedStrategy: String(fd.get('uncountedStrategy') || 'SKIP_UNCOUNTED'),
          notes: String(fd.get('notes') || '').trim() || undefined,
        }),
      });
      root.innerHTML = '';
      state.stocktakeActive = committed;
      state.stocktakeListStoreId = null;
      state.report = null;
      state.reportKey = null;
      state.productStats = null;
      state.analyticsKey = null;
      await loadData(state.data.selectedStoreId);
      render();
      toast(`تم اعتماد وترحيل الجرد ${committed.session.sessionNumber} وتحديث أرصدة المخزون والقيود بنجاح`);
    } catch (error) {
      toast(error.message, 'error');
      submitBtn.disabled = false;
    }
  });
}

function showStocktakePrintModal(detail) {
  const s = detail.session;
  const lines = detail.lines ?? [];
  const root = getModalRoot();
  const store = (state.data.stores ?? []).find((st) => st.id === s.storeId);
  const hideExpected = s.blindHidden;
  root.innerHTML = `<div class="modal-backdrop">
    <section class="modal-card invoice-detail-card stocktake-print-card" role="dialog" aria-modal="true">
      <div class="modal-heading">
        <div>
          <h3>${escapeHtml(s.status === 'DRAFT' ? 'كشف جرد مخزني للمطابقة' : 'تقرير نتيجة الجرد الشامل النهائي')}</h3>
          <p>${escapeHtml(s.sessionNumber)} — ${escapeHtml(s.title)}</p>
        </div>
        <button type="button" class="modal-close" data-close-modal aria-label="إغلاق">×</button>
      </div>
      <div>
        <div class="stocktake-print-header">
          <div>
            <h2>${escapeHtml(state.data.company.name)} ${store ? `— ${escapeHtml(store.name)}` : ''}</h2>
            <p><strong>رقم الجرد:</strong> ${escapeHtml(s.sessionNumber)} · <strong>النطاق:</strong> ${escapeHtml(stocktakeScopeLabel(s.scope, s.categoryName))} · <strong>الحالة:</strong> ${escapeHtml(stocktakeStatusMeta(s.status).label)}</p>
            <p><strong>تاريخ البدء:</strong> ${escapeHtml(formatDateTime(s.createdAt))}${s.committedAt ? ` · <strong>تاريخ الاعتماد:</strong> ${escapeHtml(formatDateTime(s.committedAt))}` : ''}</p>
          </div>
        </div>
        ${!hideExpected ? `<div class="invoice-detail-totals">
          <div><span>الأصناف المعدودة</span><strong>${s.countedLines} / ${s.totalLines}</strong></div>
          <div><span>الزيادة بالتكلفة</span><strong>+${s.surplusQty ?? 0} (${money(s.totalSurplusCost)})</strong></div>
          <div><span>العجز بالتكلفة</span><strong>-${s.shortageQty ?? 0} (${money(s.totalShortageCost)})</strong></div>
          <div><span>صافي أثر التكلفة</span><strong>${signedMoneyText(s.netVarianceCost)}</strong></div>
        </div>` : ''}
        <div class="table-scroll" style="margin-top:var(--sp-16);">
          <table class="stocktake-print-table">
            <thead>
              <tr>
                <th>#</th>
                <th>الصنف</th>
                <th>الكود / الباركود</th>
                ${!hideExpected ? '<th>المتوقع</th>' : ''}
                <th>العد الفعلي</th>
                ${!hideExpected ? '<th>الفرق</th><th>أثر التكلفة</th>' : ''}
                <th>ملاحظات</th>
              </tr>
            </thead>
            <tbody>
              ${lines.map((line, i) => `<tr>
                <td>${i + 1}</td>
                <td><strong>${escapeHtml(line.productName)}</strong>${line.variantLabel ? `<br><small>${escapeHtml(line.variantLabel)}</small>` : ''}</td>
                <td>${escapeHtml(line.sku)}${line.barcode ? `<br><small>${escapeHtml(line.barcode)}</small>` : ''}</td>
                ${!hideExpected ? `<td>${line.expectedQuantity}</td>` : ''}
                <td>${line.countedQuantity === null ? '______' : line.countedQuantity}</td>
                ${!hideExpected ? `<td>${line.varianceQty === null ? '—' : line.varianceQty> 0 ? `+${line.varianceQty}` : line.varianceQty}</td><td>${line.varianceQty === null ? '—' : signedMoneyText(line.varianceCost)}</td>` : ''}
                <td>${escapeHtml(line.reason || '')}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="stocktake-print-signatures">
          <div><span>توقيع القائم بالجرد</span><div class="sig-line"></div></div>
          <div><span>توقيع المراجع / أمين المخزن</span><div class="sig-line"></div></div>
          <div><span>اعتماد الإدارة</span><div class="sig-line"></div></div>
        </div>
      </div>
      <div class="modal-actions">
        <button type="button" class="button button-secondary" data-close-modal>إغلاق</button>
        <button type="button" class="button button-primary" id="stocktake-confirm-print-btn">طباعة الآن</button>
      </div>
    </section>
  </div>`;
  root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => { root.innerHTML = ''; }));
  root.querySelector('#stocktake-confirm-print-btn')?.addEventListener('click', () => window.print());
}

function bindStocktake() {
  if (!state.stocktakeActive) {
    if (state.stocktakeListStoreId !== state.data.selectedStoreId) {
      void loadStocktakeSessions();
    }
    document.querySelectorAll('[data-retry-stocktake-list]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.stocktakeListError = null;
        state.stocktakeListStoreId = null;
        render();
      });
    });
    const createForm = document.querySelector('#stocktake-create-form');
    const scopeRadios = createForm?.querySelectorAll('input[name="scope"]');
    const catWrap = document.querySelector('#stocktake-category-wrap');
    const zeroWrap = document.querySelector('#stocktake-zero-wrap');
    const syncScopeUi = () => {
      const checked = createForm?.querySelector('input[name="scope"]:checked')?.value || 'FULL';
      createForm?.querySelectorAll('.stocktake-scope-card').forEach((card) => {
        const input = card.querySelector('input[type="radio"]');
        card.classList.toggle('is-selected', Boolean(input?.checked));
      });
      if (catWrap) catWrap.hidden = checked !== 'CATEGORY';
      if (zeroWrap) zeroWrap.hidden = false;
    };
    scopeRadios?.forEach((r) => r.addEventListener('change', syncScopeUi));
    syncScopeUi();

    createForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (state.stocktakeCreating) return;
      const fd = new FormData(createForm);
      const scope = String(fd.get('scope') || 'FULL');
      const categoryId = String(fd.get('categoryId') || '').trim() || undefined;
      if (scope === 'CATEGORY' && !categoryId) {
        toast('اختر التصنيف المطلوب جرده أولاً', 'error');
        return;
      }
      const btn = createForm.querySelector('button[type="submit"]');
      btn.disabled = true;
      state.stocktakeCreating = true;
      try {
        const detail = await api('/api/stocktakes', {
          method: 'POST',
          body: JSON.stringify({
            storeId: state.data.selectedStoreId,
            title: String(fd.get('title') || '').trim() || undefined,
            notes: String(fd.get('notes') || '').trim() || undefined,
            scope,
            categoryId: scope === 'CATEGORY' ? categoryId : null,
            blindMode: fd.get('blindMode') === 'on',
            includeZeroStock: fd.get('includeZeroStock') === 'on',
          }),
        });
        state.stocktakeCreating = false;
        resetStocktakeUiState({ keepActive: true });
        state.stocktakeActive = detail;
        render();
        toast(`تم إنشاء جلسة الجرد ${detail.session.sessionNumber} بنجاح`);
        document.querySelector(state.stocktakeNoScanner ? '#stocktake-scan-input' : '#stocktake-scan-input')?.focus();
      } catch (error) {
        state.stocktakeCreating = false;
        btn.disabled = false;
        toast(error.message, 'error');
      }
    });

    document.querySelectorAll('.stocktake-open-btn').forEach((btn) => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const detail = await api(`/api/stocktakes/${btn.dataset.sessionId}`);
        resetStocktakeUiState({ keepList: true, keepActive: true });
        state.stocktakeActive = detail;
        render();
        if (detail.session.status === 'DRAFT') document.querySelector('#stocktake-scan-input')?.focus();
      } catch (error) {
        btn.disabled = false;
        toast(error.message, 'error');
      }
    }));
    return;
  }

  const detail = state.stocktakeActive;
  const session = detail.session;
  const sessionId = session.id;
  const isDraft = session.status === 'DRAFT';
  const currency = session.currency || state.data.company.currency || 'EGP';
  const decimals = currencyDecimals(currency);

  document.querySelector('#stocktake-back-btn')?.addEventListener('click', async () => {
    await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
    resetStocktakeUiState();
    state.licenseBypassForBackups = false;
    state.license = await api('/api/license/status').catch(() => state.license);
    render();
  });

  document.querySelectorAll('[data-stk-tab]').forEach((btn) => btn.addEventListener('click', () => {
    if (btn.disabled) return;
    state.stocktakeTab = btn.dataset.stkTab;
    render();
  }));

  document.querySelectorAll('[data-stk-view]').forEach((btn) => btn.addEventListener('click', () => {
    const nextMode = btn.dataset.stkView === 'cards' ? 'cards' : 'table';
    state.stocktakeViewMode = nextMode;
    localStorage.setItem('retailos_stocktake_view_mode', nextMode);
    render();
  }));

  document.querySelector('#stocktake-category-filter')?.addEventListener('change', (e) => {
    state.stocktakeCategory = e.target.value;
    render();
  });

  const searchInput = document.querySelector('#stocktake-line-search');
  searchInput?.addEventListener('input', (event) => {
    state.stocktakeQuery = event.target.value;
    const cursor = event.target.selectionStart;
    render();
    const next = document.querySelector('#stocktake-line-search');
    next?.focus();
    next?.setSelectionRange(cursor, cursor);
  });

  document.querySelector('#stocktake-print-btn')?.addEventListener('click', async () => {
    await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
    showStocktakePrintModal(state.stocktakeActive);
  });

  if (!isDraft) return;

  document.querySelectorAll('[data-stk-input-mode]').forEach((btn) => btn.addEventListener('click', () => {
    const isManual = btn.dataset.stkInputMode === 'manual';
    state.stocktakeNoScanner = isManual;
    state.stocktakeSmartOpen = false;
    localStorage.setItem('retailos_stocktake_no_scanner', isManual ? '1' : '0');
    render();
    document.querySelector('#stocktake-scan-input')?.focus();
  }));

  document.querySelectorAll('[data-scan-step]').forEach((btn) => btn.addEventListener('click', () => {
    state.stocktakeScanStep = Math.max(1, Number(btn.dataset.scanStep) || 1);
    render();
    document.querySelector('#stocktake-scan-input')?.focus();
  }));

  document.querySelector('#stocktake-scan-step-input')?.addEventListener('change', (e) => {
    state.stocktakeScanStep = Math.max(1, Math.min(9999, Math.trunc(Number(e.target.value) || 1)));
    render();
    document.querySelector('#stocktake-scan-input')?.focus();
  });

  const smartScanInput = document.querySelector('#stocktake-scan-input');
  const smartResultsBox = document.querySelector('#stocktake-smart-results');
  const refreshSmartDropdown = () => {
    if (!smartResultsBox) return;
    const hasQuery = String(state.stocktakeSmartQuery ?? '').trim().length> 0;
    const shouldShow = state.stocktakeSmartOpen && (state.stocktakeNoScanner || hasQuery);
    smartResultsBox.hidden = !shouldShow;
    smartResultsBox.innerHTML = shouldShow ? renderStocktakeSmartDropdownHtml(state.stocktakeSmartQuery, state.stocktakeActive) : '';
  };

  smartScanInput?.addEventListener('focus', () => {
    state.stocktakeSmartQuery = smartScanInput.value;
    state.stocktakeSmartOpen = state.stocktakeNoScanner || smartScanInput.value.trim().length> 0;
    refreshSmartDropdown();
  });

  smartScanInput?.addEventListener('input', () => {
    state.stocktakeSmartQuery = smartScanInput.value;
    state.stocktakeSmartHighlight = 0;
    state.stocktakeSmartOpen = state.stocktakeNoScanner || smartScanInput.value.trim().length> 0;
    refreshSmartDropdown();
  });

  smartScanInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      state.stocktakeSmartOpen = false;
      refreshSmartDropdown();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const matches = findStocktakeSmartMatches(smartScanInput.value, state.stocktakeActive);
    if (!matches.length) return;
    e.preventDefault();
    state.stocktakeSmartOpen = true;
    const deltaIdx = e.key === 'ArrowDown' ? 1 : -1;
    state.stocktakeSmartHighlight = (state.stocktakeSmartHighlight + deltaIdx + matches.length) % matches.length;
    refreshSmartDropdown();
  });

  smartScanInput?.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement?.closest?.('.stocktake-scan-wrap')) return;
      state.stocktakeSmartOpen = false;
      refreshSmartDropdown();
    }, 150);
  });

  smartResultsBox?.addEventListener('mousedown', (e) => {
    if (e.target.closest('button')) e.preventDefault();
  });

  smartResultsBox?.addEventListener('click', (e) => {
    const adjustBtn = e.target.closest('[data-smart-adjust]');
    if (adjustBtn) {
      const lineId = adjustBtn.dataset.smartAdjust;
      const delta = Number(adjustBtn.dataset.delta || 1);
      void applyStocktakeDeltaUpdate(sessionId, lineId, delta, { clearSmart: false, refocusScan: true });
      return;
    }
    const addBtn = e.target.closest('[data-smart-add]');
    if (addBtn) {
      const variantId = addBtn.dataset.smartAdd;
      const deltaNum = Number(addBtn.dataset.delta);
      const addDelta = deltaNum>= 0 ? deltaNum : undefined;
      void applyStocktakeCatalogPick(sessionId, variantId, addDelta, { clearSmart: false, refocusScan: true });
      return;
    }
    const focusBtn = e.target.closest('[data-smart-focus]');
    if (focusBtn) {
      const lineId = focusBtn.dataset.smartFocus;
      state.stocktakeSmartOpen = false;
      state.stocktakeSmartQuery = '';
      if (state.stocktakeTab !== 'ALL' || state.stocktakeCategory || state.stocktakeQuery) {
        state.stocktakeTab = 'ALL';
        state.stocktakeCategory = '';
        state.stocktakeQuery = '';
        render();
      } else {
        refreshSmartDropdown();
      }
      const targetRow = document.querySelector(`[data-row-line-id="${lineId}"]`);
      targetRow?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const qtyInput = targetRow?.querySelector('.stocktake-qty-input');
      qtyInput?.focus();
      qtyInput?.select();
    }
  });

  document.querySelector('#stocktake-scan-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const code = smartScanInput?.value?.trim();
    if (!code) return;
    const lower = code.toLowerCase();
    const lines = state.stocktakeActive?.lines ?? [];
    const exactInLines = lines.some((l) => (l.barcode && l.barcode.toLowerCase() === lower) || l.sku.toLowerCase() === lower);
    const exactInCatalog = (state.data?.products ?? []).some((p) => (
      p.isActive !== false && p.itemKind !== 'SERVICE' && (
        (p.barcode && p.barcode.toLowerCase() === lower)
        || p.sku.toLowerCase() === lower
        || (p.variants ?? []).some((v) => v.isActive !== false && ((v.barcode && v.barcode.toLowerCase() === lower) || v.sku.toLowerCase() === lower))
      )
    ));
    const step = state.stocktakeScanStep || 1;
    if (exactInLines || exactInCatalog) {
      await performStocktakeBarcodeScan(sessionId, code, step);
      return;
    }
    const smartMatches = findStocktakeSmartMatches(code, state.stocktakeActive);
    if (!smartMatches.length) {
      if (!state.stocktakeNoScanner) playStocktakeBeep(false);
      toast(`لم يتم العثور على منتج مطابق لـ "${code}"`, 'error');
      smartScanInput?.focus();
      smartScanInput?.select();
      return;
    }
    const picked = smartMatches[Math.min(state.stocktakeSmartHighlight ?? 0, smartMatches.length - 1)] || smartMatches[0];
    if (picked.kind === 'line') {
      await applyStocktakeDeltaUpdate(sessionId, picked.lineId, step, { clearSmart: true, refocusScan: true });
    } else {
      await applyStocktakeCatalogPick(sessionId, picked.variantId, step, { clearSmart: true, refocusScan: true });
    }
  });

  document.querySelector('#stocktake-add-variant-btn')?.addEventListener('click', async () => {
    const sel = document.querySelector('#stocktake-add-variant-select');
    const variantId = sel?.value;
    if (!variantId) { toast('اختر الصنف أولاً لإدراجه في الجرد', 'error'); return; }
    await applyStocktakeCatalogPick(sessionId, variantId, undefined, { clearSmart: false, refocusScan: false });
  });

  document.querySelectorAll('[data-quick-scan-id]').forEach((btn) => btn.addEventListener('click', () => {
    const lineId = btn.dataset.quickScanId;
    const delta = Number(btn.dataset.quickDelta || 1);
    void applyStocktakeDeltaUpdate(sessionId, lineId, delta, { clearSmart: false, refocusScan: false });
  }));

  const queueLinePatch = (lineId, patch) => {
    state.stocktakeDirtyMap[lineId] = { ...(state.stocktakeDirtyMap[lineId] ?? {}), ...patch };
    syncStocktakeDomSummaryAndSavedPill();
    const row = document.querySelector(`[data-row-line-id="${lineId}"]`);
    const line = (state.stocktakeActive.lines ?? []).find((l) => l.id === lineId);
    if (row && line) {
      row.classList.toggle('is-needs-cost', Boolean(line.needsSurplusCost));
      const varTd = row.querySelector('.stocktake-var-cell');
      if (varTd) varTd.innerHTML = renderStocktakeRowVarianceHtml(line, state.stocktakeActive.session);
      const activeEl = document.activeElement;
      const wasEditingCost = activeEl?.classList?.contains('stocktake-cost-input') && activeEl?.dataset?.lineId === lineId;
      if (!wasEditingCost) {
        const finTd = row.querySelector('.stocktake-fin-td');
        if (finTd) {
          finTd.innerHTML = renderStocktakeFinancialCellHtml(line, state.stocktakeActive.session, decimals, currency);
          bindCostInput(finTd.querySelector('.stocktake-cost-input'));
        }
      }
    }
    if (stocktakeFlushTimer) clearTimeout(stocktakeFlushTimer);
    stocktakeFlushTimer = setTimeout(() => { void flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false }); }, 450);
  };

  const bindCostInput = (input) => {
    if (!input) return;
    input.addEventListener('input', () => {
      const lineId = input.dataset.lineId;
      const line = (state.stocktakeActive.lines ?? []).find((l) => l.id === lineId);
      if (!line) return;
      const raw = input.value.trim();
      if (!raw) {
        line.overrideUnitCost = null;
        queueLinePatch(lineId, { overrideUnitCost: null });
        return;
      }
      try {
        const minorStr = toMinor(raw, decimals);
        line.overrideUnitCost = { amount: minorStr, currency, decimals };
        queueLinePatch(lineId, { overrideUnitCost: minorStr });
      } catch { /* invalid override cost is ignored */ }
    });
  };

  document.querySelectorAll('.stocktake-cost-input').forEach(bindCostInput);

  document.querySelectorAll('.stocktake-qty-input').forEach((input) => {
    input.addEventListener('input', () => {
      const lineId = input.dataset.lineId;
      const line = (state.stocktakeActive.lines ?? []).find((l) => l.id === lineId);
      if (!line) return;
      const raw = input.value.trim();
      const qty = raw === '' ? null : Math.max(0, Math.trunc(Number(raw) || 0));
      line.countedQuantity = qty;
      queueLinePatch(lineId, { countedQuantity: qty });
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const allInputs = [...document.querySelectorAll('.stocktake-qty-input')];
      const idx = allInputs.indexOf(input);
      if (idx === -1) return;
      const target = allInputs[e.shiftKey ? idx - 1 : idx + 1];
      if (target) {
        target.focus();
        target.select();
      }
    });
  });

  document.querySelectorAll('.stocktake-reason-input').forEach((input) => input.addEventListener('input', () => {
    const lineId = input.dataset.lineId;
    const line = (state.stocktakeActive.lines ?? []).find((l) => l.id === lineId);
    if (!line) return;
    line.reason = input.value;
    queueLinePatch(lineId, { reason: input.value.trim() || null });
  }));

  const applyImmediateLineUpdate = async (lineId, countedQuantity) => {
    await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
    try {
      const updated = await api(`/api/stocktakes/${sessionId}/lines`, {
        method: 'PATCH',
        skipConfirm: true,
        body: JSON.stringify({ lines: [{ lineId, countedQuantity }] }),
      });
      state.stocktakeActive = updated;
      state.stocktakeListStoreId = null;
      render();
    } catch (error) {
      toast(error.message, 'error');
    }
  };

  document.querySelectorAll('.stocktake-step-btn').forEach((btn) => btn.addEventListener('click', () => {
    const lineId = btn.dataset.lineId;
    const step = Number(btn.dataset.step || 1);
    const line = (state.stocktakeActive.lines ?? []).find((l) => l.id === lineId);
    if (!line) return;
    const nextQty = Math.max(0, Number(line.countedQuantity ?? 0) + step);
    void applyImmediateLineUpdate(lineId, nextQty);
  }));

  document.querySelectorAll('.stocktake-match-btn').forEach((btn) => btn.addEventListener('click', () => {
    const lineId = btn.dataset.lineId;
    const line = (state.stocktakeActive.lines ?? []).find((l) => l.id === lineId);
    if (!line || line.expectedQuantity === null) return;
    void applyImmediateLineUpdate(lineId, line.expectedQuantity);
  }));

  document.querySelectorAll('.stocktake-clear-btn').forEach((btn) => btn.addEventListener('click', () => {
    void applyImmediateLineUpdate(btn.dataset.lineId, null);
  }));

  document.querySelector('#stocktake-save-draft-btn')?.addEventListener('click', async () => {
    await flushStocktakeDirtyLines(sessionId, { silent: false, rerender: true });
    toast('تم حفظ مسودة الجرد في قاعدة البيانات');
  });

  document.querySelector('#stocktake-toggle-blind-btn')?.addEventListener('click', async () => {
    await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
    try {
      const updated = await api(`/api/stocktakes/${sessionId}/settings`, {
        method: 'PATCH',
        skipConfirm: true,
        body: JSON.stringify({ blindMode: !session.blindMode }),
      });
      state.stocktakeActive = updated;
      state.stocktakeListStoreId = null;
      if (updated.session.blindHidden && (state.stocktakeTab === 'VARIANCE' || state.stocktakeTab === 'MATCHED')) state.stocktakeTab = 'ALL';
      render();
      toast(updated.session.blindMode ? 'تم تفعيل وضع الجرد الأعمى' : 'تم إظهار الرصيد المتوقع والفروقات للمراجعة');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#stocktake-mark-exact-btn')?.addEventListener('click', async () => {
    await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
    const accepted = await showConfirmModal({
      title: 'مطابقة الأصناف غير المعدودة',
      message: `هل تريد تسجيل جميع الأصناف المتبقية بدون عدّ (${session.uncountedLines} صنف) مطابقة لرصيد النظام الحالي؟`,
      confirmText: 'نعم، طابق المتبقي',
      cancelText: 'إلغاء',
    });
    if (!accepted) return;
    try {
      const updated = await api(`/api/stocktakes/${sessionId}/lines`, {
        method: 'PATCH',
        skipConfirm: true,
        body: JSON.stringify({ action: 'MARK_REMAINING_EXACT' }),
      });
      state.stocktakeActive = updated;
      state.stocktakeListStoreId = null;
      render();
      toast('تمت مطابقة جميع الأصناف غير المعدودة للنظام');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#stocktake-cancel-btn')?.addEventListener('click', async () => {
    await flushStocktakeDirtyLines(sessionId, { silent: true, rerender: false });
    try {
      await api(`/api/stocktakes/${sessionId}/cancel`, { method: 'POST', body: '{}' });
      resetStocktakeUiState();
      render();
      toast('تم إلغاء مسودة الجرد دون أي تغيير على المخزون');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#stocktake-commit-btn')?.addEventListener('click', () => {
    void showStocktakeCommitModal(sessionId);
  });
}

// Test harnesses (node:vm) set this flag to drive start() deterministically; production always auto-starts.
if (window.__RETAILOS_DISABLE_AUTOSTART__ !== true) {
  start();
}
