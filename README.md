<div align="center">
  <img src="assets/eddydesk-banner.svg?v=2" alt="Eddy Support Toolkit — инструменты для HelpDeskEddy" width="100%">

  <h1>Eddy Support Toolkit</h1>
  <p>Неофициальный внутренний userscript для коллег техподдержки DocsInBox.<br>Добавляет инструменты для удобной работы с заявками в HelpDeskEddy.</p>

  <a href="https://raw.githubusercontent.com/Sinusis/EST/main/EST.user.js">
    <img src="https://img.shields.io/badge/Install-Tampermonkey-16869a?style=for-the-badge" alt="Установить через Tampermonkey">
  </a>
  <a href="https://github.com/Sinusis/EST/issues">
    <img src="https://img.shields.io/badge/Support-GitHub-26364a?style=for-the-badge&logo=github&logoColor=white" alt="Сообщить о проблеме на GitHub">
  </a>

  <br>
  <sub>Текущая версия: <strong>1.7.17</strong> · неофициальная внутренняя надстройка</sub>
</div>

---

> **Внутренний инструмент для коллег.** Eddy Support Toolkit не является официальным продуктом DocsInBox или HelpDeskEddy.

## Что внутри

| Модуль | Возможности |
| --- | --- |
| **Хотбар эмодзи** | Быстро вставляет эмодзи в ответ или комментарий и запоминает новые эмодзи, которые вы используете. |
| **Звук уведомлений** | Заменяет стандартный звук Eddy выбранным аудиофайлом. Есть проверка звука, настройка громкости и возврат к стандартному звуку. Файл — до 8 МБ. |
| **Цветовые метки заявок** | Помечает заявку цветом из настраиваемой палитры. Яркость градиента регулируется; цвет синхронизируется со вкладкой заявки и сохраняется, пока строка временно отсутствует в списке. |

Модули включаются отдельно. Настройки открываются из меню профиля, под пунктом **«Фильтры заявок»**.

Для меток нажмите цветную кнопку в строке заявки и выберите цвет. Настроить палитру можно в Eddy Support Toolkit: **ЛКМ** выбирает цвет, **ПКМ** удаляет его, кнопка **+** добавляет новый.

## Установка

1. Установите [Tampermonkey](https://www.tampermonkey.net/), если он ещё не установлен.
2. Откройте **[EST.user.js](https://raw.githubusercontent.com/Sinusis/EST/main/EST.user.js)**.
3. Подтвердите установку в Tampermonkey.
4. Откройте HelpDeskEddy и выберите нужные модули в **Eddy Support Toolkit**.

Скрипт работает на `docsinbox.helpdeskeddy.com/ru/`.

## Обновления

Tampermonkey проверяет скрипт по `@updateURL` и загружает его из этого репозитория. Новая версия появится после проверки обновлений Tampermonkey; частота проверки зависит от настроек менеджера скриптов.

Чтобы проверить вручную, запустите проверку обновлений в меню Tampermonkey, затем обновите страницу HelpDeskEddy. Настройки модулей и сохранённые цвета остаются в хранилище Tampermonkey.

## Предложения и ошибки

Идеи для новых модулей и сообщения о проблемах можно оставить в [Issues](https://github.com/Sinusis/EST/issues).

## Автор

Связаться с автором: [@LasqaMortale в Telegram](https://t.me/LasqaMortale).

<div align="center">
  <a href="https://t.me/LasqaMortale">
    <img src="assets/telegram-lasqamortale-qr.png" alt="QR-код Telegram профиля @LasqaMortale" width="220">
  </a>
  <br>
  <sub>Отсканируй QR-код, чтобы открыть Telegram.</sub>
</div>
