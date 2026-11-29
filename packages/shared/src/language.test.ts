import { describe, expect, it } from 'vitest';
import { detectLanguage, nextLanguage, requestedLanguage } from './language.js';

describe('the language of a message, from its words', () => {
  it.each([
    ['आज मैंने सूरज से पाँच बोरी चावल खरीदे।', 'hi'],
    ['Aaj maine Suraj se 5 bori chawal kharide.', 'hi'],
    ['Suraj se 5 bori rice kharida, 2400 per bori.', 'hi'],
    ['Godown 1 mein kitna chana hai?', 'hi'],
    ['Sharma Kirana ka kitna udhaar baaki hai?', 'hi'],
    ['payment cash mein hua, rate 2400 per bori tha', 'hi'],
    ['I purchased 5 bags of rice from Suraj today.', 'en'],
    ['How much chana is in Godown 1?', 'en'],
    ['Sold 3 bags to Advik at 2600 each, paid in cash', 'en'],
  ])('%s → %s', (text, lang) => expect(detectLanguage(text).lang).toBe(lang));

  it.each([
    'haan',
    'haan ji',
    '50 kilo',
    'cash mein',
    'Godown 1',
    'ok',
    'confirm',
    'Suraj',
    '2400',
    'Dono G1',
  ])('a short answer does not decide: %s', (text) => expect(detectLanguage(text).lang).toBeNull());
});

describe('the conversation keeps its language', () => {
  it('starts from the first decisive message, else the app language', () => {
    expect(nextLanguage(null, 'Suraj se 5 bori chawal kharida, 2400 per bori.')).toBe('hi');
    expect(nextLanguage(null, 'I purchased 5 bags of rice from Suraj today.')).toBe('en');
    expect(nextLanguage(null, '50 kilo', 'en')).toBe('en');
    expect(nextLanguage(null, '50 kilo', 'hi')).toBe('hi');
  });

  it('short answers and English business words do not switch it', () => {
    for (const said of [
      'haan',
      '50 kilo',
      'cash mein',
      'Godown 1',
      'payment cash',
      'rice',
      'haan record kar do',
      'confirm',
    ])
      expect(nextLanguage('hi', said)).toBe('hi');
    for (const said of ['haan', '50 kilo', 'cash mein', 'Godown 1', 'haan record kar do'])
      expect(nextLanguage('en', said)).toBe('en');
  });

  it('a whole sentence in the other language, or an explicit request, switches it', () => {
    expect(nextLanguage('hi', 'I sold 3 bags to Gupta from the second godown')).toBe('en');
    expect(nextLanguage('en', 'Aaj maine Gupta ko 3 bori chana becha')).toBe('hi');
    expect(nextLanguage('hi', 'English mein baat karo')).toBe('en');
    expect(nextLanguage('en', 'please speak in Hindi')).toBe('hi');
    expect(requestedLanguage('अंग्रेज़ी में बताइए')).toBe('en');
    expect(requestedLanguage('Suraj se 5 bori')).toBeNull();
  });
});
