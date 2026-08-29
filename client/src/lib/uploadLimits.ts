// Единый источник правды по размерам загрузки на клиенте. Серверный жёсткий потолок
// (routes/upload.ts, MAX_UPLOAD_BYTES) держим синхронным с MAX_ATTACHMENT_BYTES — сервер
// про назначение файла не знает и режет всё общим лимитом, поэтому аватары/иконки
// ограничиваем строже уже здесь, до загрузки.
export const MAX_ATTACHMENT_MB = 50
export const MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_MB * 1024 * 1024

// Аватары пользователя, аватары групп и иконки сообществ: большой файл им не нужен,
// а хранить их компактными дешевле. Строже общего лимита вложений.
export const MAX_IMAGE_UPLOAD_MB = 5
export const MAX_IMAGE_UPLOAD_BYTES = MAX_IMAGE_UPLOAD_MB * 1024 * 1024

export const attachmentTooLargeMessage = `Файл слишком большой (максимум ${MAX_ATTACHMENT_MB} МБ)`
export const imageTooLargeMessage = `Файл слишком большой (до ${MAX_IMAGE_UPLOAD_MB} МБ)`
