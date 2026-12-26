/**
 * Single configuration source for Rohit Gym.
 * Change WHATSAPP_NUMBER once here (or via .env WHATSAPP_NUMBER on the server)
 * and every "Book a free trial" button updates automatically.
 */
export const GYM_CONFIG = {
  name: 'Rohit Gym',
  owner: 'Rohit Vooda',
  city: 'Visakhapatnam',
  WHATSAPP_NUMBER: '917207819299',
  WHATSAPP_MESSAGE:
    'Hi Rohit Gym, I want to book my free trial session in Visakhapatnam.',
  KILO_START: 20,
  KILO_END: 180,
};

export function getWhatsAppUrl(customMessage, overrideNumber) {
  const num = String(overrideNumber || GYM_CONFIG.WHATSAPP_NUMBER).replace(/\D/g, '');
  const msg = encodeURIComponent(customMessage || GYM_CONFIG.WHATSAPP_MESSAGE);
  return `https://wa.me/${num}?text=${msg}`;
}

export const COPY = {
  headline: 'Ukku laanti body. Oka roju lo raadu.',
  subhead: 'Strength training in Visakhapatnam. First session free.',
  steel: 'No mirror selfies. No shortcuts. Just steel, a coach and a plan.',
  programs: [
    {
      name: 'Beginner Strength.',
      line: '8 weeks. Learn the squat, the press and the deadlift, safely.',
    },
    {
      name: 'Powerlifting.',
      line: 'Three lifts. Get honestly strong at them.',
    },
    {
      name: 'Fat Loss with Weights.',
      line: 'Keep the muscle, lose the rest.',
    },
  ],
  howItStarts: '1. Come for a free trial. 2. A coach checks your form. 3. You leave with a plan.',
  timings: '5 AM to 11 AM. 4 PM to 10 PM. Monday to Saturday.',
  fire: 'Steel is made in fire.',
  lift: 'Your turn.',
  cta: 'Book a free trial',
  footer: 'Rohit Gym, Visakhapatnam.',
};
