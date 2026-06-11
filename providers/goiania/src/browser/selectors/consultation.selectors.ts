export const goianiaConsultationSelectors = {
  consultationForm: 'form[data-form], #FormConsulta, form',
  registrationInput: '#Input_InscricaoCadastral, input[name="insc"]',
  processInput: '#Input_Processo, input[name="processo"]',
  yearInput: '#Input_Ano, input[name="ano"]',
  installmentInput: '#Input_Parcela, input[name="parcela"]',
  paymentDateSelect: '#Input_DataPagamento, select[name="data"]',
  submitButton: '#btn_Consultar, input[type="button"][value="Consultar"], button[type="submit"]',
  captchaContainer: ".g-recaptcha",
  captchaSiteKey: "[data-sitekey]",
  recaptchaResponse: 'textarea[name="g-recaptcha-response"]',
  resultTable: "table",
  pageBody: "body"
} as const;
