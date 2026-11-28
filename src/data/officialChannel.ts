/**
 * Posts of the official San channel (`app/chat/channel.tsx`): everything the app gained, from the
 * first build on, oldest first. Bundled with the app, so a new post ships with the update that
 * brings the feature (OTA included) and the channel works offline. Nothing is fetched or sent.
 *
 * The services the app runs on (hosting, database, storage, realtime, the AI and speech providers)
 * are written as «###» on purpose: the channel tells what changed for people, not which vendors
 * run it. The privacy policy (docs/privacy.html) is where data flows are disclosed, not here.
 *
 * A new post goes at the END, with a new unique `id` and its date. Keep both languages.
 */
export interface ChannelPost {
  id: string;
  /** Local date, YYYY-MM-DD. */
  date: string;
  ru: { title: string; body: string };
  en: { title: string; body: string };
}

export const CHANNEL_POSTS: ChannelPost[] = [
  {
    id: 'p01',
    date: '2026-05-26',
    ru: {
      title: 'Привет, это San 👋',
      body: 'Первая версия: регистрация с эмодзи вместо аватарки, профили, лента, тёмная тема и плавающая панель вкладок. Аккаунты и посты живут в базе ###.',
    },
    en: {
      title: 'Hi, this is San 👋',
      body: 'The first version: sign-up with an emoji instead of a photo, profiles, a feed, a dark theme and a floating tab bar. Accounts and posts live in a ### database.',
    },
  },
  {
    id: 'p02',
    date: '2026-05-29',
    ru: {
      title: 'Фото, комментарии и браузер',
      body: 'До 6 фото в посте с каруселью, комментарии, подписки, баннер в профиле, встроенный браузер и индикатор обновления приложения по воздуху.',
    },
    en: {
      title: 'Photos, comments and a browser',
      body: 'Up to 6 photos per post in a carousel, comments, follows, a profile banner, an in-app browser and an over-the-air update indicator.',
    },
  },
  {
    id: 'p03',
    date: '2026-06-02',
    ru: {
      title: 'Работает и без сети',
      body: 'Всё, что вы уже видели, открывается мгновенно и без интернета: кэш постов, профилей и картинок. Просмотр фото с зумом и описанием автора.',
    },
    en: {
      title: 'Works offline too',
      body: 'Everything you have seen opens instantly, even offline: posts, profiles and images are cached. A photo viewer with zoom and the author\'s caption.',
    },
  },
  {
    id: 'p04',
    date: '2026-06-06',
    ru: {
      title: 'Темы, шрифты и форматирование',
      body: '26 цветовых тем, размер и семейство шрифта, форматирование текста: жирный, курсив, спойлер, код, зачёркнутый, @упоминания и #хэштеги. Всплывающие уведомления о действиях.',
    },
    en: {
      title: 'Themes, fonts and formatting',
      body: '26 colour themes, font size and family, text formatting: bold, italic, spoiler, code, strikethrough, @mentions and #hashtags. Toasts for every action.',
    },
  },
  {
    id: 'p05',
    date: '2026-06-09',
    ru: {
      title: 'Аккаунты и защита',
      body: 'До трёх аккаунтов с переключением по аватарке, вход по ключу устройства и PIN. Защита от спама и фишинговых ссылок, значки верификации во всём приложении.',
    },
    en: {
      title: 'Accounts and protection',
      body: 'Up to three accounts, switched from the avatar, sign-in with a device key and a PIN. Spam and phishing-link protection, verification badges everywhere.',
    },
  },
  {
    id: 'p06',
    date: '2026-06-13',
    ru: {
      title: 'Мини-приложения и San AI',
      body: 'Мини-приложения: создавайте, открывайте во весь экран, сворачивайте и делитесь ими. San AI меняет тему, имя, эмодзи и шрифт по просьбе и придумывает собственные темы (модель ###).',
    },
    en: {
      title: 'Mini apps and San AI',
      body: 'Mini apps: create them, open them full screen, minimise and share them. San AI changes your theme, name, emoji and font on request and invents themes of its own (### model).',
    },
  },
  {
    id: 'p07',
    date: '2026-06-17',
    ru: {
      title: 'Чаты',
      body: 'Личные сообщения: ответ, копирование, правка и удаление, архив и категории, настройки чата (фон, шрифт, скругление), фото и GIF, поиск по переписке, ссылки с превью.',
    },
    en: {
      title: 'Chats',
      body: 'Direct messages: reply, copy, edit and delete, an archive and categories, per-chat settings (background, font, corners), photos and GIFs, search in a chat, link previews.',
    },
  },
  {
    id: 'p08',
    date: '2026-06-21',
    ru: {
      title: 'Музыка, виджет и иконки',
      body: 'Чат с музыкой: поиск песен и превью прямо в приложении. Виджет на экране «Домой», выбор иконки приложения, перевод сообщений по нажатию. Фото теперь хранятся на ###.',
    },
    en: {
      title: 'Music, a widget and icons',
      body: 'A music chat: search songs and play previews right in the app. A home-screen widget, a choice of app icons, tap-to-translate messages. Photos are now stored on ###.',
    },
  },
  {
    id: 'p09',
    date: '2026-06-25',
    ru: {
      title: 'Два языка и стекло',
      body: 'Русский и английский интерфейс. Жидкое стекло на панели вкладок и в чатах, пиксельные иконки для тем, встроенный монитор производительности.',
    },
    en: {
      title: 'Two languages and glass',
      body: 'Russian and English throughout. Liquid glass on the tab bar and in chats, pixel icons for themes, a built-in performance monitor.',
    },
  },
  {
    id: 'p10',
    date: '2026-06-30',
    ru: {
      title: 'Живые чаты и новый сервер',
      body: 'Сообщения приходят сразу, без обновления (###). Блокировка пользователей, списки подписчиков, новый профиль. Приложение переехало на свой сервер на ### с базой ###.',
    },
    en: {
      title: 'Live chats and a new server',
      body: 'Messages arrive at once, no refresh needed (###). Blocking, follower lists, a redesigned profile. The app moved to its own server on ### with a ### database.',
    },
  },
  {
    id: 'p11',
    date: '2026-08-14',
    ru: {
      title: 'Медиа и уведомления',
      body: 'Общая панель эмодзи и GIF, стикеры и свои GIF, push-уведомления, закреплённые сообщения, разделители по дням, полноэкранный просмотр, «печатает…», закрепление и перетаскивание чатов.',
    },
    en: {
      title: 'Media and notifications',
      body: 'One panel for emoji and GIFs, stickers and your own GIFs, push notifications, pinned messages, day separators, a full-screen viewer, "typing…", pinning and reordering chats.',
    },
  },
  {
    id: 'p12',
    date: '2026-11-04',
    ru: {
      title: 'San стал мессенджером',
      body: 'Общую ленту убрали: приложение открывается на сообщениях, а посты и комментарии живут в профилях. Новое меню удержания чата и отключение уведомлений для отдельного чата.',
    },
    en: {
      title: 'San is a messenger now',
      body: 'The shared feed is gone: the app opens on your messages, and posts and comments live on profiles. A new long-press menu for chats and per-chat mute.',
    },
  },
  {
    id: 'p13',
    date: '2026-11-14',
    ru: {
      title: 'Своё стекло и новый вход',
      body: 'Наше собственное жидкое стекло на всех стеклянных поверхностях. Один экран для входа и регистрации, QR-код профиля со сканером, несколько значков у одного человека, ссылки-чипы с иконкой сервиса, свёрнутые мини-приложения в полосе внизу.',
    },
    en: {
      title: 'Our own glass and a new sign-in',
      body: 'Our own liquid glass on every glass surface. One screen for signing in and up, a profile QR code with a scanner, several badges per person, link chips with the service\'s icon, minimised mini apps in a bar at the bottom.',
    },
  },
  {
    id: 'p14',
    date: '2026-11-22',
    ru: {
      title: 'Голосовой ввод',
      body: 'Нажмите на микрофон и говорите: слова появляются в поле сообщения (распознавание на нашем сервере, ###). За удержанным сообщением размывается чат, баннер профиля плавно переходит в страницу, новый заголовок чата в его цвете.',
    },
    en: {
      title: 'Voice input',
      body: 'Tap the mic and speak: the words appear in the message field (recognised on our server, ###). The chat behind a held message is blurred, the profile banner melts into the page, a new chat header in the chat\'s colour.',
    },
  },
  {
    id: 'p15',
    date: '2026-11-27',
    ru: {
      title: 'Жесты и музыка внизу',
      body: 'Чат и профиль можно смахнуть за край. В профиле при прокрутке появляется «рука». Плеер музыки стал строкой в полосе внизу, как мини-приложение. San AI показывает превью темы до применения.',
    },
    en: {
      title: 'Gestures and music at the bottom',
      body: 'Drag a chat or a profile away by its edge. A "hand" appears as a profile scrolls. The music player is a row of the bottom bar, like a mini app. San AI previews a theme before applying it.',
    },
  },
  {
    id: 'p16',
    date: '2026-11-28',
    ru: {
      title: 'Официальный канал',
      body: 'Это он. Здесь будут все новости San. Удержание сообщений в San AI и Музыке теперь как в обычном чате: можно провести пальцем к нужному действию. Канал можно добавить в список чатов кнопкой внизу.',
    },
    en: {
      title: 'The official channel',
      body: 'This is it. All San news will be here. Holding a message in San AI and Music now works as in a normal chat: slide to an action without lifting. Add the channel to your chat list with the button below.',
    },
  },
];

/** The newest post, for the chat-list row's preview line. */
export const LATEST_CHANNEL_POST = CHANNEL_POSTS[CHANNEL_POSTS.length - 1];
