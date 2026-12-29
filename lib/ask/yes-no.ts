// A yes or a no is only right under the question it answers. So the two are written in one step: the answer's title is that question, and its first
// word is the reply to it. "What changed today" is no yes or no question, so it gets the plain title and the fact alone.
const what = /\b(?:what|whats|which|when|where|who|whos|whose|why|how|kab|kaun\w*|kitn\w+|kaha|kahan|yavaga|yavdu|yaavdu|eshtu|elli)\b|ಯಾವ|ಎಷ್ಟು|ಎಲ್ಲಿ/i;
export const yesNo = (words: string, plain: string, question: string, yes: boolean, fact: string) =>
  what.test(words) ? { title: plain, summary: fact } : { title: question[0].toUpperCase() + question.slice(1), summary: `${yes ? "Yes" : "No"}. ${fact}` };
