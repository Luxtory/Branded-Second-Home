export const directNotificationMessages = {
  title: 'Reserva Luxchange Direct confirmada',
  stay: (checkin: string, checkout: string) => `Entrada em ${checkin}. Saída em ${checkout}.`,
} as const;
