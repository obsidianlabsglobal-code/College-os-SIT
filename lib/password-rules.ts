// What a new password may not be. Checked where one is set, never at sign-in, so nobody is locked out by a new rule. The list is
// small and built in: the passwords people choose most, and words anyone would try first here. Nothing is sent anywhere.
export const PASSWORD_MIN = 10;

const common = new Set(`password passw0rd password1 password12 password123 password1234 passcode 123456 1234567 12345678 123456789 1234567890 0123456789 12345678910
111111 11111111 1111111111 000000 00000000 0000000000 123123 123123123 1234512345 654321 987654321 9876543210 112233 11223344 1122334455 121212 abc123 abcd1234
abcdef abcdefgh abcdefghij abcdefghijk a1b2c3d4 qwerty qwerty1 qwerty12 qwerty123 qwerty1234 qwertyuiop asdfgh asdfghjkl asdfghjkl1 zxcvbn zxcvbnm 1q2w3e4r 1q2w3e4r5t 1qaz2wsx
qazwsx qazwsxedc iloveyou iloveyou1 iloveyou123 welcome welcome1 welcome123 letmein letmein123 admin admin1 admin12 admin123 admin1234 administrator root toor guest test test123
testing testing123 changeme changeme123 change123 default secret secret123 login login123 master monkey dragon football football1 baseball cricket cricket123 sunshine princess
princess1 superman batman spiderman pokemon starwars shadow michael jordan charlie daniel jessica computer internet samsung google facebook whatsapp instagram india india123
indian bharat bharat123 mysore mysore123 mysuru mysuru123 bangalore bangalore123 bengaluru karnataka karnataka123 ganesh ganesha jaishreeram jaihind jaihind123
sairam omsairam hanuman lakshmi college college1 college123 student student1 student123 students teacher teacher1 teacher123 faculty faculty123 principal principal123 office
office123 school school123 university engineer engineer123 engineering nexus nexus123 collegeos trustno1 whatever freedom hello hello123 helloworld money lovely`.split(/\s+/));

const plain = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
const letters = (value: string) => plain(value).replace(/@/g, "a").replace(/0/g, "o").replace(/1/g, "i").replace(/3/g, "e").replace(/\$|5/g, "s").replace(/[^a-z]/g, "");

/** Why this password cannot be used, in plain words, or null when it can. `about` is the person's name, email and college. */
export function weakPassword(password: string, about: readonly (string | null | undefined)[] = []): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} letters, numbers or signs.`;
  if (password.length > 128) return "Use at most 128 letters, numbers or signs.";
  const whole = plain(password).replace(/\s/g, ""), bare = whole.replace(/[^a-z0-9]/g, "");
  // "Password@2026!" is still the word password with an ending everyone adds.
  const stem = bare.replace(/^\d+|\d+$/g, "");
  const swapped = letters(password), swappedStem = letters(whole.replace(/^\d+|\d+$/g, ""));
  if ([whole, bare, stem, swapped, swappedStem].some(form => form && common.has(form)))
    return "This password is one of the most used ones, so it is easy to guess. Try three or four words that do not belong together.";
  if (new Set(bare || whole).size < 5) return "This password repeats the same few letters or numbers. Try three or four words that do not belong together.";
  if ("01234567890123456789".includes(bare) || "98765432109876543210".includes(bare) || "abcdefghijklmnopqrstuvwxyz".includes(bare)) return "This password is a run of letters or numbers in order, so it is easy to guess.";
  for (const text of about) {
    const parts = plain(text ?? "").split(/@/)[0].split(/[^a-z0-9]+/).filter(part => part.length >= 4);
    const joined = parts.join("");
    // The name or email with a few characters around it: what is left must be a password of its own.
    for (const part of [joined, ...parts]) if (part.length >= 4 && bare.includes(part) && bare.replaceAll(part, "").length < 8)
      return "This password is too close to your name, email or college. Leave them out.";
  }
  return null;
}
