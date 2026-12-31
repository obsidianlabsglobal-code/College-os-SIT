// Needs a Kannada reader.
// Every Kannada word the ask box understands is in this one file: Kannada typed in English letters and in Kannada script. They were
// written without a Kannada speaker checking them, so a reader who knows the language should go through this list before anyone relies
// on it. Nothing here is shown on a screen; a wrong word can only make the ask box offer the wrong choice or none.
// Same shape as lib/ask/words.ts: meaning, then the words for it ("_" joins the words of a phrase).

export const kannadaLatin: Record<string, string> = {
  TODAY: "ivattu ivathu indu",
  TOMORROW: "nale naale nalge naalege",
  DAYAFTER: "nadiddu naadiddu",
  YESTERDAY: "ninne nenne ninnedu ninnedhu monne",
  MONDAY: "somavara somvaara", TUESDAY: "mangalavara", WEDNESDAY: "budhavara", THURSDAY: "guruvara", FRIDAY: "shukravara", SATURDAY: "shanivara", SUNDAY: "bhanuvara",
  WANT: "beku bekittu bekagide kodi kodu",
  SHOW: "torisu torsi thorisu nodu nodbeku nodi",
  WHERE: "elli yelli ellide ellidhe",
  WHEN: "yavaga yaavaga yavag",
  HOWMUCH: "eshtu yeshtu estu",
  WHO: "yaru yaaru yaara",
  MY: "nanna nanage nange namma nan",
  DETAIL: "hesaru hesar",
  WHAT: "yav yava yaava",
  FILLER: "alli illi bandide bandidhe ide idhe idya idhya ideya illa_andre andre madi madu madbeku maadbeku madbekidre haaki haki en yen eega iga ivaga agutte aagutte agatte aagatte aguthe innu innoo inna ante anta antha andre aadre adre aadru alva allva alwa illade jothe jote munche aamele amele mele kelage olage horage tumba thumba nanu naanu navu naavu neevu nimma nimge avra avara avru ivru ivara avanu avalu sari haudu houdu hogi hogutte hogtini barthini kelu keli hogidya hogide hogidhe togondu thagondu madi_kodi heltira gottagalla gottagilla bega nidhana matte kooda kuda saha maathra mathra hoytu hoythu hoyithu madidra madidraa madidara madidru maadidru maadidra madidare madidira madidya madthara madthira madtira madtara madtare kodtira kodthira ge ke dalli nalli li hege yenu enu mattu maga guru aytha aaytha aayta ayitha aytu aagide agide agidya agbeku aagbeku hogbeku hogbeka hogbahuda siguthe sigutte siguththe barutte barathe baratte bandide bandidya bidi heli helu tilisi swalpa saaku yavattu yaavattu yaake yake nam ivaru avaru gottilla gotta",
  ATTENDANCE: "haajari hajari haajarathi hajarati",
  ABSENT: "bandilla baralilla gairu_hajari",
  LEAVE: "raje rajaa",
  HOLIDAY: "rajadina",
  EXAM: "pariksha parikshe pareekshe",
  RESULT: "phalitamsha",
  MARKS: "anka ankagalu",
  WRONG: "tappu tappagi",
  PAY: "kattoke kattoku kattbeku kattabeku",
  FEES: "shulka",
  NOTICE: "suchane soochane",
  TIMETABLE: "velapatti",
  LETTER: "patra",
  CERTIFICATE: "pramana_patra",
  LIBRARY: "granthalaya",
  BOOK: "pustaka",
  ALL: "ella yella ellaa yellaa",
  NOT: "beda bedi",
  CLASS: "paata paatha taragati tharagathi",
  TEACHER: "meshtru mestru upadhyaya",
  BROKEN: "kettide kettidhe kettogide haalagide halagide",
  LOST: "kaledu_hogide kaldu_hogide kaledide",
  COMPLAINT: "dooru duuru",
  CLUB: "sangha",
  HELP: "sahaya",
};

export const kannadaScript: Record<string, string> = {
  TODAY: "ಇಂದು ಇವತ್ತು",
  TOMORROW: "ನಾಳೆ",
  DAYAFTER: "ನಾಡಿದ್ದು",
  YESTERDAY: "ನಿನ್ನೆ",
  MONDAY: "ಸೋಮವಾರ", TUESDAY: "ಮಂಗಳವಾರ", WEDNESDAY: "ಬುಧವಾರ", THURSDAY: "ಗುರುವಾರ", FRIDAY: "ಶುಕ್ರವಾರ", SATURDAY: "ಶನಿವಾರ", SUNDAY: "ಭಾನುವಾರ",
  WANT: "ಬೇಕು ಬೇಕಾಗಿದೆ ಕೊಡಿ",
  SHOW: "ತೋರಿಸಿ ತೋರಿಸು ನೋಡಬೇಕು",
  WHERE: "ಎಲ್ಲಿ ಎಲ್ಲಿದೆ",
  WHEN: "ಯಾವಾಗ",
  HOWMUCH: "ಎಷ್ಟು",
  WHO: "ಯಾರು",
  MY: "ನನ್ನ ನನಗೆ ನಮ್ಮ",
  FILLER: "ಇದೆ ಮತ್ತು ಏನು ಹೇಗೆ",
  ATTENDANCE: "ಹಾಜರಾತಿ ಹಾಜರಿ",
  ABSENT: "ಗೈರು ಗೈರುಹಾಜರಿ",
  LEAVE: "ರಜೆ",
  HOLIDAY: "ರಜಾದಿನ",
  EXAM: "ಪರೀಕ್ಷೆ",
  RESULT: "ಫಲಿತಾಂಶ",
  MARKS: "ಅಂಕ ಅಂಕಗಳು",
  FEES: "ಶುಲ್ಕ",
  NOTICE: "ಸೂಚನೆ",
  TIMETABLE: "ವೇಳಾಪಟ್ಟಿ",
  CLASS: "ತರಗತಿ",
  LETTER: "ಪತ್ರ",
  CERTIFICATE: "ಪ್ರಮಾಣಪತ್ರ ಪ್ರಮಾಣ_ಪತ್ರ",
  LIBRARY: "ಗ್ರಂಥಾಲಯ",
  BOOK: "ಪುಸ್ತಕ",
  BUS: "ಬಸ್ ಬಸ್ಸು",
  BROKEN: "ಕೆಟ್ಟಿದೆ ಹಾಳಾಗಿದೆ",
  LOST: "ಕಳೆದುಹೋಗಿದೆ",
  COMPLAINT: "ದೂರು",
  HELP: "ಸಹಾಯ",
};

/** Several classes of one question ("naale mattu nadiddu"), read by lib/aura/attendance-question.ts. */
export const kannadaAttendance = { and: "mattu", dayAfter: ["nadiddu", "naadiddu"] };

/** Verbs and everyday turns, and the English words that are read in their place (lib/ask/words.ts). Patterns, because the ending of a verb says who did
 * it and when, and everybody spells it in another way: "madidra", "maadidaara". */
export const kannadaTurns: [string, string][] = [
  ["cancelled", "cancel (?:a+gid[a-z]*|a+yi?t[a-z]*)"], ["postponed", "postpone (?:a+gid[a-z]*|a+yi?t[a-z]*)"], ["teaches", "kalis(?:u|o)t+(?:h)?a+re|kalisodu|heliko(?:d|du)t+(?:h)?a+re"], ["taught", "kalisid(?:r|d)u|heliko(?:t|tt)r?u|helikottidd?(?:u|are)"], ["fever", "jwara|jvara|jwar"], ["sick", "hush?a+r ?il+a|a+ram il+a"],
  ["cannot come", "bar(?:a|o|ok|akk|alikk|okk)(?:e|ke)? ?a+g(?:al+a|ol+a|ta ?il+a|tha ?il+a)|baralla|barolla|bar(?:okke|akke) sadhya ?il+a"], ["what to do", "e+nu? ma+d(?:li|odu|beku|bekku|ona|ali)|yenu? ma+d(?:li|odu|beku|ona|ali)"], ["what happened", "e+nu? ?a+yi?th?u|yenu? a+yi?th?u"],
  ["lost", "kal(?:e|a)du ?(?:ho(?:yt|yit|ayt|gid|gidh)[a-z]*|kond[a-z]*)|kaledo?h?ytu?|kaledu?kond[a-z]*"], ["over", "mugid(?:id|idh|u ?ho)[a-z]*|mugi(?:t|th|tt)[aou]*"], ["left", "ulid(?:id|idh|iv|ir)[a-z]*|ba+ki ide"],
  ["change", "badal(?:isi|isu|isbeku|isabeku|ayis[a-z]*)"], ["changed", "badal ?(?:ide|agide)"], ["late", "tada a+g[a-z]*"], ["gave", "ko(?:tt|t)(?:id|idh|idd)[a-z]*|ko(?:tt|t)r?u"], ["come", "ban(?:t|th|tt)[au]|ban(?:d|dh)(?:id|idh|idd)?(?:a+r[ae]?|r[ua])|bar(?:t|tt|th|tth)a+r[ae]+"], ["not come", "bandil+a|barl?il+a"],
  ["checked", "check (?:ma+d(?:id|idh|idd)[a-z]*|a+yi?tha|a+gid[a-z]*)|nodid(?:r|d|a)[a-z]*"], ["friend", "sneh?itha?|geleya|gelathi"], ["who", "ya+rige|ya+rannu"], ["which", "yavd(?:u|a)|ya+vdu"], ["how to", "hege ma+d(?:odu|beku|ona)"], ["days", "divasa"], ["until", "vara?g(?:u|e|oo)"],
];
