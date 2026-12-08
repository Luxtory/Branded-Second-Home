/** Estado dos formulários da locação externa (compartilhado entre as Server Actions e os componentes de cliente). */

/**
 * Oferta do Titular: a chave nasce com a revisão (mesma intenção = mesma chave: duplo envio repete o resultado
 * gravado); recusa gravada troca a chave; recusa sem operação mantém a chave utilizável.
 */
export interface RentalOfferFormState {
  readonly key: string;
  readonly rejection: string | null;
}

export type RentalConfirmField =
  'channel' | 'external_reference' | 'authorization_ref' | 'gross' | 'retained';

/**
 * Confirmação do Admin: os campos voltam só aos próprios controles (nunca a log ou mensagem); bruto e retido são fatos
 * declarados, e repasse, comissão e líquido só existem como resultado gravado pelo servidor.
 */
export interface RentalConfirmFormState {
  readonly key: string;
  readonly values: Readonly<Partial<Record<RentalConfirmField, string>>>;
  readonly fieldErrors: Readonly<Partial<Record<RentalConfirmField, true>>>;
  readonly rejection: string | null;
}
