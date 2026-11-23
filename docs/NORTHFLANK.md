# Деплой Cloud TG на Northflank

## Первый запуск

Northflank собрал и запустил коммит [`82b3e01`](https://github.com/dulikmixail/cloud-tg/commit/82b3e0103808a614562001b22d9db690d12b26b9).

| Параметр  | Значение                                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| Сайт      | [Cloud TG](https://p01--cloud-tg--7v6jtk9p2r8n.code.run/)                                                  |
| Сервис    | [`Default / cloud-tg`](https://app.northflank.com/t/mikhailbraaaps-team/project/default/services/cloud-tg) |
| Исходники | Приватный репозиторий [`dulikmixail/cloud-tg`](https://github.com/dulikmixail/cloud-tg), ветка `main`      |
| Тариф     | Developer Sandbox (Free), один экземпляр `nf-compute-10` с 0,1 vCPU и 256 МиБ памяти                       |
| Регион    | Europe West (London)                                                                                       |

1. Добавили [`Dockerfile`](../Dockerfile) и [`.dockerignore`](../.dockerignore).
   Сборка на Node.js 26 экспортирует Next.js в `out/`. Nginx раздаёт этот каталог.
2. Создали приватный репозиторий и запушили `main` с полной историей. Для `git push`
   с рабочего компьютера настроили SSH deploy key с правом записи в этот репозиторий.
3. Добавили репозиторий в список доступных для GitHub App Northflank. Создали
   **Combined Service** из `main`, выбрали Dockerfile `/Dockerfile` с контекстом `/`.
4. Настроили публичный порт `80 / HTTP`. Northflank выдал HTTPS-адрес `code.run`.
5. Проверили, что сборка завершилась успешно и запущен один экземпляр. Главная
   страница и оба файла WebAssembly Telegram-клиента вернули `200` по HTTPS.

CI/CD включён. После пуша в `main` Northflank собирает образ из нового коммита и
разворачивает его. Статус сборки и текущий коммит видны в панели сервиса.

Сервис раздаёт статическое приложение. Оно хранит сессию в браузере и передаёт
файлы напрямую в Telegram. Для доступа к бэкапам с нового адреса сайта нужно
подключить тот же аккаунт Telegram.

## Вход на сайт через Nginx

[Конфигурация Nginx](../deploy/nginx/cloud-tg-auth.conf) включает HTTP Basic Auth
для страницы, JavaScript и остальных ресурсов сайта. Вход на сайт и вход в
Telegram выполняются отдельно.

1. На своём компьютере выполни `htpasswd -nB -C 8 cloud-tg`. Введи отдельный
   случайный пароль для сайта, когда утилита его запросит. Сохрани пароль в
   менеджере паролей и скопируй всю выведенную строку `cloud-tg:$2y$…`.
2. В сервисе Northflank открой **Environment → Secret files → Add file**. Вставь
   эту строку в содержимое файла, укажи путь `/etc/nginx/cloud-tg.htpasswd` и
   сохрани изменения. Это [секретный файл для запущенного контейнера](https://northflank.com/docs/v1/application/secure/upload-secret-files).
3. После настройки секрета выпусти версию с конфигурацией Nginx пушем в `main`.
   При запуске контейнер копирует секрет в `/run/cloud-tg/` с правами чтения для
   группы `nginx`. Nginx запускается только при наличии непустого секретного файла.

После деплоя открой HTTPS-ссылку в приватном окне. Браузер должен запросить
логин `cloud-tg` и пароль. Для проверки HTTP-ответов можно использовать `curl`.

```sh
cloud_tg_url='https://p01--cloud-tg--7v6jtk9p2r8n.code.run/'
curl --head "$cloud_tg_url"
curl --head --user cloud-tg "$cloud_tg_url"
```

Первый запрос должен вернуть `401` с заголовком `WWW-Authenticate`, второй после
ввода правильного пароля должен вернуть `200`. Прямые запросы к JS и `.wasm` без
логина также должны вернуть `401`.
