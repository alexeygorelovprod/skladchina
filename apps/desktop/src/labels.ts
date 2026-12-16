export const STATUS: Record<string, string> = {
  draft: "черновик",
  active: "работает",
  frozen: "заморожен",
  closed: "закрыт",
  calculated: "рассчитан",
  confirmed: "подтверждён",
  obligated: "к выплате",
  marked_paid: "отправлено",
  posted: "проведено",
  pending_vote: "ждёт голосов",
  rejected: "отклонено",
  approved: "принято",
  open: "идёт",
  new: "новая",
  in_progress: "в работе",
  done: "сделана",
  cancelled: "отменена",
  exited: "вышел",
};

export const MEMBER: Record<string, string> = {
  active: "в составе",
  exited: "вышел",
};

export const ROLE: Record<string, string> = {
  founder: "основатель",
  partner: "партнёр",
  observer: "наблюдатель",
  guest: "гость",
};

export const KIND: Record<string, string> = {
  money: "деньги",
  property: "имущество",
  work: "работа",
  income: "доход",
  expense: "расход",
  fixed: "фиксированные",
  by_contribution: "по вкладам",
  month: "месяц",
  quarter: "квартал",
};

export const SUBJECT: Record<string, string> = {
  expense: "Крупный расход",
  task_rules: "Правила задач",
  period_rules: "Правила периода",
  reserve_rate: "Размер резерва",
  spend_limit: "Лимит расхода",
  observer_appoint: "Назначить наблюдателя",
  work_contribution: "Вклад работой",
  share_change: "Изменить доли",
  admit_partner: "Принять партнёра",
  exclude_partner: "Исключить партнёра",
  close_business: "Закрыть бизнес",
};

export const BLOCKER: Record<string, string> = {
  NOT_DRAFT: "бизнес уже запущен",
  NO_PARTNERS: "нужен хотя бы один партнёр",
  CONTRIBUTIONS_PENDING: "не все вклады подтверждены",
  NO_SHARE_TABLE: "нет таблицы долей",
  SHARE_SUM: "доли не складываются в 100%",
  SHARES_NOT_ACCEPTED: "не все партнёры приняли доли",
};

export const ERRORS: Record<string, string> = {
  OFFLINE: "Сервер не отвечает. Проверьте, что API запущен на порту 4000.",
  VALIDATION: "Проверьте заполнение полей.",
  BAD_MONEY: "Сумма указана неверно. Пример: 1500.50",
  DEMO_EMAIL: "Демо-почта не входит в систему. Откройте витрину без входа.",
  NAME_REQUIRED: "При первом входе укажите имя.",
  BAD_CODE: "Неверный код.",
  CODE_EXPIRED: "Код истёк. Запросите новый.",
  USER_BLOCKED: "Учётная запись заблокирована.",
  RATE_LIMITED: "Слишком много запросов кода. Подождите.",
  NOT_FOUND: "Запись не найдена.",
  NOT_A_MEMBER: "Вы не участник этого бизнеса.",
  NOT_DRAFT: "Операция доступна только в черновике.",
  NOT_ACTIVE: "Бизнес ещё не запущен или уже закрыт.",
  FOUNDER_ONLY: "Это может сделать только основатель.",
  SHARE_MODE: "Так доли в этом бизнесе не задаются.",
  SHARE_SUM: "Сумма долей должна быть ровно 100%.",
  NO_SHARE_TABLE: "Сначала предложите таблицу долей.",
  NO_CONTRIBUTIONS: "Сначала подтвердите вклады.",
  ALREADY_MEMBER: "Участник уже в этом бизнесе.",
  INVITE_EXPIRED: "Срок приглашения истёк.",
  INVITE_EMAIL: "Приглашение выписано на другую почту.",
  DEMO_READONLY: "Демо-бизнес только для просмотра.",
  BUSINESS_FROZEN: "Бизнес заморожен администратором.",
  BUSINESS_CLOSED: "Бизнес закрыт.",
  VOTE_CLOSED: "Голосование уже завершено.",
  VOTE_FINAL: "Вы уже проголосовали.",
  ZERO_SHARE: "С нулевой долей голосовать нельзя.",
  TASK_STATE: "Задачу нельзя перевести в этот статус.",
  PAYOUT_STATE: "Выплата сейчас в другом состоянии.",
  FILE_TYPE: "Можно загрузить JPEG, PNG, WEBP или PDF до 5 МБ.",
  LAST_PARTNER: "Нельзя исключить последнего партнёра.",
  TARGET_INVALID: "Участник выбран неверно.",
  ALREADY_PROPOSED: "Это уже предложено.",
  COMPLAINT_SELF: "Нельзя пожаловаться на себя.",
  FORBIDDEN: "Недостаточно прав.",
  INTERNAL: "Внутренняя ошибка сервера.",
};

export function label(map: Record<string, string>, key: string): string {
  return map[key] ?? key;
}
