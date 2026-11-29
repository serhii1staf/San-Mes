/**
 * Posts of the official San channel (`app/chat/channel.tsx`): what the app gained, from the first
 * build on, oldest first. Bundled with the app, so a new post ships with the update that brings the
 * feature (OTA included) and the channel works offline. Nothing is fetched or sent.
 *
 * ── EVERY LINE IS A COMMIT (Nov 2026) ────────────────────────────────────────────────────────────
 *
 * Reported: some of the first version's text "не соответствует тому, что есть в оригинале", made
 * up. Each post is now a day (or a few days) of `git log`: `date` and `time` are those of the last
 * `feat` commit it covers, and each item is one `feat` commit of that span, said in plain words with
 * nothing added. A feature that was later removed or switched off is still listed on the day it
 * came, marked so, and the day it went says so.
 *
 * The services the app runs on (hosting, database, storage, realtime, monitoring, the AI and speech
 * providers) are written as «###» on purpose. The privacy policy (docs/privacy.html) is where data
 * flows are disclosed, not here.
 *
 * A new post goes at the END, with a new unique `id`, the date and time of its commits and both
 * languages.
 */
export interface ChannelPost {
  id: string;
  /** Local date of the last commit the post covers, YYYY-MM-DD. */
  date: string;
  /** Its local time, HH:MM. */
  time: string;
  ru: { title: string; items: string[] };
  en: { title: string; items: string[] };
}

export const CHANNEL_POSTS: ChannelPost[] = [
  {
    id: 'p01', date: '2026-05-26', time: '23:28',
    ru: { title: 'Первый запуск', items: [
      'Дизайн-система, навигация и все основные экраны',
      'Плавающая панель вкладок, тёмная тема и логотип',
      'Регистрация с эмодзи вместо аватарки',
      'Регистрация и вход пишут в настоящую базу (###)',
    ] },
    en: { title: 'First launch', items: [
      'A design system, navigation and all the main screens',
      'A floating tab bar, a dark theme and the logo',
      'Sign-up with an emoji instead of a photo',
      'Sign-up and sign-in write to a real database (###)',
    ] },
  },
  {
    id: 'p02', date: '2026-05-27', time: '01:16',
    ru: { title: 'Браузер и профиль', items: [
      'Встроенный браузер и иконки соцсетей',
      'Баннер профиля, комментарии, подписки',
      'Политика конфиденциальности',
    ] },
    en: { title: 'Browser and profile', items: [
      'An in-app browser and real social icons',
      'Profile banners, comments, follow and unfollow',
      'A privacy policy',
    ] },
  },
  {
    id: 'p03', date: '2026-05-28', time: '22:32',
    ru: { title: 'Фото и работа без сети', items: [
      'Индикатор обновления по воздуху с прогрессом',
      'Свой экран загрузки',
      'До 6 фото в посте, карусель с точками',
      'Кэш: открывается без интернета',
      'Просмотр фото с зумом, автором и описанием',
      'Репосты и коллаж из фото в профиле',
    ] },
    en: { title: 'Photos and offline', items: [
      'An over-the-air update indicator with progress',
      'A custom splash screen',
      'Up to 6 photos per post, a carousel with dots',
      'A cache: things open without internet',
      'A photo viewer with zoom, author and caption',
      'Reposts and photo collages on profiles',
    ] },
  },
  {
    id: 'p04', date: '2026-05-29', time: '23:50',
    ru: { title: 'Темы, шрифты, аккаунты', items: [
      'Браузер сворачивается в мини-полосу',
      'Значки верификации на всех экранах',
      'Экран оформления с живыми превью, 26 тем',
      'Размер и семейство шрифта',
      'Форматирование: жирный, курсив, спойлер, код, зачёркнутый, подчёркнутый',
      'Всплывающие уведомления о действиях',
      'Антиспам: лимиты и проверка фишинговых ссылок',
      'До 3 аккаунтов с переключением по аватарке',
    ] },
    en: { title: 'Themes, fonts, accounts', items: [
      'The browser minimises into a mini bar',
      'Verification badges on every screen',
      'An appearance screen with live previews, 26 themes',
      'Font size and family',
      'Formatting: bold, italic, spoiler, code, strikethrough, underline',
      'Toasts for actions',
      'Anti-spam: rate limits and phishing-link checks',
      'Up to 3 accounts, switched from the avatar',
    ] },
  },
  {
    id: 'p05', date: '2026-05-30', time: '23:39',
    ru: { title: 'Мини-приложения', items: [
      'Создавать, искать и открывать мини-приложения',
      'Полноэкранный режим с кнопками «свернуть» и «закрыть»',
      'Редактирование мини-приложений',
    ] },
    en: { title: 'Mini apps', items: [
      'Create, browse and open mini apps',
      'Full screen with minimise and close buttons',
      'Editing mini apps',
    ] },
  },
  {
    id: 'p06', date: '2026-05-31', time: '02:48',
    ru: { title: 'San AI', items: [
      'Чат с ИИ, который меняет тему и профиль (модель ###)',
      '50 запросов в день, смена режима и шрифта',
      'Свои темы от ИИ в «Оформлении»',
    ] },
    en: { title: 'San AI', items: [
      'An AI chat that changes your theme and profile (### model)',
      '50 requests a day, mode and font changes',
      'AI-made themes in Appearance',
    ] },
  },
  {
    id: 'p07', date: '2026-06-05', time: '23:34',
    ru: { title: 'Чаты', items: [
      'Меню сообщения: ответить, копировать, изменить, удалить',
      'Категории чатов и архив',
      'Настройки чата: фон, шрифт, скругление, имя',
      'Ссылки в сообщениях нажимаются',
    ] },
    en: { title: 'Chats', items: [
      'A message menu: reply, copy, edit, delete',
      'Chat categories and an archive',
      'Chat settings: background, font, corners, name',
      'Links in messages are tappable',
    ] },
  },
  {
    id: 'p08', date: '2026-06-06', time: '23:14',
    ru: { title: 'Фото в чатах и превью ссылок', items: [
      'Фото и GIF в чате',
      'Поиск по переписке',
      'Виджет на экране «Домой»',
      'Выбор иконки приложения',
      'Новый экран приветствия и шаг с эмодзи',
      'Правила и политика на legal.san-m-app.com',
      'Фото хранятся на ###',
      'Превью ссылок и встроенный видеоплеер',
    ] },
    en: { title: 'Photos in chats and link previews', items: [
      'Photos and GIFs in chats',
      'Search in a conversation',
      'A home-screen widget',
      'A choice of app icons',
      'A new welcome screen and an emoji step',
      'Terms and privacy on legal.san-m-app.com',
      'Photos are stored on ###',
      'Link previews and an in-app video player',
    ] },
  },
  {
    id: 'p09', date: '2026-06-07', time: '18:46',
    ru: { title: 'Музыка и GIF', items: [
      'Кнопка GIF в поле ввода чата и комментариев',
      'Чат с музыкой: поиск песен и 30-секундные превью',
    ] },
    en: { title: 'Music and GIFs', items: [
      'A GIF button in the chat and comment composers',
      'A music chat: song search and 30-second previews',
    ] },
  },
  {
    id: 'p10', date: '2026-06-12', time: '22:07',
    ru: { title: 'Два языка', items: [
      'Интерфейс на русском и английском',
      'Плавающая панель вкладок из стекла',
      'Монитор производительности',
      'Новые экраны: редактор профиля, шрифты, настройки чата с живыми превью',
    ] },
    en: { title: 'Two languages', items: [
      'The interface in Russian and English',
      'A floating glass tab bar',
      'A performance monitor',
      'New screens: profile editor, fonts, chat settings with live previews',
    ] },
  },
  {
    id: 'p11', date: '2026-06-13', time: '15:43',
    ru: { title: 'Пиксельные иконки', items: [
      '70 пиксельных персонажей',
      'Карусель иконок к темам San AI',
      'Стекло на поверхностях чата',
      'Перевод сообщения из меню',
      'Астрономическая картинка дня в настройках',
    ] },
    en: { title: 'Pixel icons', items: [
      '70 pixel characters',
      'An icon carousel for San AI themes',
      'Glass on chat surfaces',
      'Translate a message from its menu',
      'An astronomy picture of the day in settings',
    ] },
  },
  {
    id: 'p12', date: '2026-06-15', time: '13:12',
    ru: { title: 'Живые чаты и свой сервер', items: [
      'Сообщения, правки и удаления приходят сразу (###)',
      'Мини-приложения создаются из San AI',
      'Короткие ссылки на мини-приложения с карточкой',
      'Подписчики и подписки, блокировка пользователей',
      'Новый профиль',
      'Свой сервер на ### с базой ###',
    ] },
    en: { title: 'Live chats and our own server', items: [
      'Messages, edits and deletions arrive at once (###)',
      'Mini apps can be made from San AI',
      'Short mini-app links with a card',
      'Followers and following, blocking users',
      'A new profile',
      'Our own server on ### with a ### database',
    ] },
  },
  {
    id: 'p13', date: '2026-06-21', time: '12:57',
    ru: { title: 'Жидкое стекло и уведомления', items: [
      'В меню сообщения можно провести пальцем к действию',
      'Жидкое стекло на панели вкладок, в профиле и чатах',
      'Запрет скриншотов профилей и чатов',
      'Общая панель эмодзи и GIF, недавние GIF',
      'Звук отправки',
      'Push-уведомления',
    ] },
    en: { title: 'Liquid glass and notifications', items: [
      'Slide to an action in the message menu',
      'Liquid glass on the tab bar, profiles and chats',
      'A screenshot lock for profiles and chats',
      'One panel for emoji and GIFs, recent GIFs',
      'A send sound',
      'Push notifications',
    ] },
  },
  {
    id: 'p14', date: '2026-06-27', time: '00:28',
    ru: { title: 'Темы профиля', items: [
      'Темы профиля с 16 пейзажами (через день отключены)',
      'Украшения шапки профиля',
      'Блоки кода в сообщениях',
      'Плавная загрузка картинок',
    ] },
    en: { title: 'Profile themes', items: [
      'Profile themes with 16 landscapes (switched off a day later)',
      'Profile header decorations',
      'Code blocks in messages',
      'Smooth image loading',
    ] },
  },
  {
    id: 'p15', date: '2026-08-24', time: '22:08',
    ru: { title: 'Закрепы и ответы', items: [
      'Новый заголовок и режим выбора чатов',
      'Разделители по дням и закреплённые сообщения',
      'Закрепление и перетаскивание чатов',
      'Индикатор «печатает…»',
      'Ответ свайпом влево в комментариях',
      'Счётчики непрочитанных',
      'Пересылка поста в чат',
    ] },
    en: { title: 'Pins and replies', items: [
      'A new header and chat selection mode',
      'Day separators and pinned messages',
      'Pinning and reordering chats',
      'A "typing…" indicator',
      'Swipe left to reply in comments',
      'Unread counters',
      'Forwarding a post to a chat',
    ] },
  },
  {
    id: 'p16', date: '2026-08-30', time: '00:21',
    ru: { title: 'Стикеры и медиа', items: [
      'Наборы стикеров, в том числе анимированные',
      'Просмотр медиа: карточка и полный экран',
      '@имя открывает профиль',
      'Уведомление внутри приложения стеклянной плашкой',
      'Список устройств',
      'Заголовок чата — баннер собеседника',
    ] },
    en: { title: 'Stickers and media', items: [
      'Sticker packs, animated ones included',
      'A media viewer: a card and full screen',
      '@username opens the profile',
      'In-app notifications as a glass pill',
      'A list of devices',
      'The chat header is the other person\'s banner',
    ] },
  },
  {
    id: 'p17', date: '2026-11-17', time: '23:48',
    ru: { title: 'San стал мессенджером', items: [
      'Ленту убрали, приложение открывается на сообщениях',
      'Подписки и подписчиков убрали',
      'Посты и комментарии живут в профилях',
      'Меню удержания чата и отключение уведомлений',
      'Новые «Оформление» и настройки чата с живым превью',
    ] },
    en: { title: 'San is a messenger now', items: [
      'The feed is gone, the app opens on messages',
      'Following and followers are gone',
      'Posts and comments live on profiles',
      'A chat hold menu and per-chat mute',
      'New Appearance and chat settings with a live preview',
    ] },
  },
  {
    id: 'p18', date: '2026-11-22', time: '23:35',
    ru: { title: 'Своё стекло', items: [
      'Наше собственное жидкое стекло на всех стеклянных поверхностях',
      'Новое поле ввода: отправка внутри поля',
      'Новый заголовок чата',
      'Новые сообщения плавно появляются',
      'Один экран для входа и регистрации',
    ] },
    en: { title: 'Our own glass', items: [
      'Our own liquid glass on every glass surface',
      'A new composer: send inside the field',
      'A new chat header',
      'New messages fade in',
      'One screen for signing in and up',
    ] },
  },
  {
    id: 'p19', date: '2026-11-26', time: '22:57',
    ru: { title: 'Голосовой ввод', items: [
      'Удержанное сообщение всегда видно целиком',
      'QR-код профиля со сканером',
      'Автор может отключить комментарии к посту',
      'Ссылки — аккуратные чипы с иконкой сервиса',
      'У одного человека может быть несколько значков',
      'Свёрнутое мини-приложение — полоса внизу',
      'На iPhone чат за удержанным сообщением размывается',
      'Голосовой ввод: распознавание на нашем сервере (###)',
    ] },
    en: { title: 'Voice input', items: [
      'A held message is always shown whole',
      'A profile QR code with a scanner',
      'Authors can turn off comments on a post',
      'Links are neat chips with the service\'s icon',
      'One person can hold several badges',
      'A minimised mini app is a bar at the bottom',
      'On iPhone the chat behind a held message is blurred',
      'Voice input: recognised on our server (###)',
    ] },
  },
  {
    id: 'p20', date: '2026-11-28', time: '20:45',
    ru: { title: 'Жесты и рука', items: [
      'Чат и профиль смахиваются за край',
      'В профиле при прокрутке появляется «рука»',
      'San AI показывает превью темы',
      'Плеер музыки — строка в полосе внизу',
      'Новые меню мини-приложений в San AI',
    ] },
    en: { title: 'Gestures and the hand', items: [
      'Drag a chat or a profile away by its edge',
      'A "hand" appears as a profile scrolls',
      'San AI previews a theme',
      'The music player is a row of the bottom bar',
      'New mini-app menus in San AI',
    ] },
  },
  {
    id: 'p21', date: '2026-11-29', time: '00:57',
    ru: { title: 'Официальный канал', items: [
      'Все новости San в одном канале',
      'Канал можно добавить в список чатов',
    ] },
    en: { title: 'The official channel', items: [
      'All San news in one channel',
      'The channel can be added to your chat list',
    ] },
  },
];

/** The newest post, for the chat-list row's preview line. */
export const LATEST_CHANNEL_POST = CHANNEL_POSTS[CHANNEL_POSTS.length - 1];

/** A post as one message: the title in bold, then its items, one per line. */
export function channelPostText(post: ChannelPost, locale: string, markup = true): string {
  const copy = locale === 'ru' ? post.ru : post.en;
  const title = markup ? `**${copy.title}**` : copy.title;
  return `${title}\n${copy.items.map((s) => `• ${s}`).join('\n')}`;
}

/** The post's moment as an ISO string, for the chat's day-separator labels. */
export function channelPostIso(post: ChannelPost): string {
  const [y, m, d] = post.date.split('-').map(Number);
  const [hh, mm] = post.time.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm).toISOString();
}
