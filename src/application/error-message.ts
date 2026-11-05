import { BackupError, isAbort } from '@/domain/errors';

export function errorMessage(error: unknown): string {
  if (error instanceof BackupError) {
    return error.message;
  }
  const message = error instanceof Error ? error.message : '';
  const flood = /FLOOD(?:_PREMIUM)?_WAIT[_ ](\d+)/u.exec(message);
  if (flood?.[1]) {
    return `Telegram ограничил запросы. Повторите через ${flood[1]} с. Загрузка сохранена.`;
  }
  if (/PHONE_CODE_(INVALID|EXPIRED)/u.test(message)) {
    return 'Код неверный или истёк. Проверьте код или начните вход заново.';
  }
  if (message.includes('PASSWORD_HASH_INVALID')) {
    return 'Неверный пароль двухэтапной аутентификации.';
  }
  if (message.includes('API_ID_INVALID')) {
    return 'Проверьте API ID и API Hash приложения Telegram.';
  }
  if (message.includes('PHONE_NUMBER_INVALID')) {
    return 'Введите номер телефона в международном формате.';
  }
  if (/AUTH_KEY_UNREGISTERED|SESSION_REVOKED|SESSION_EXPIRED/u.test(message)) {
    return 'Сессия Telegram завершена. Выйдите из приложения и подключите аккаунт снова.';
  }
  if (message.includes('AbortError') || isAbort(error)) {
    return 'Операция приостановлена.';
  }
  return 'Операция не завершена. Проверьте соединение и попробуйте снова.';
}
