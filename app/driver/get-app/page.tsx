import type {Metadata} from "next";
import type {ReactNode} from "react";
import s from "./get-app.module.css";

export const metadata:Metadata={title:"Driver app download and guide · NEXUS Driver"};

// Public install guide for the NEXUS Driver Android app (android/). No sign-in: the transport office sends drivers here.
// The APK is published at /downloads/nexus-driver.apk separately; the link is shown even before the file is there.
const apk="/downloads/nexus-driver.apk";
const Both=({kn,en}:{kn:ReactNode;en:ReactNode})=><><span className={s.kn}>{kn}</span><span className={s.en} lang="en-IN">{en}</span></>;
const steps:{icon:string;kn:string;en:string;textKn:string;textEn:string;action?:ReactNode}[]=[
  {icon:"⬇",kn:"ಆ್ಯಪ್ ಡೌನ್‌ಲೋಡ್ ಮಾಡಿ",en:"Download the app",
    textKn:"ಬಸ್ ಫೋನ್‌ನಲ್ಲಿ ಕೆಳಗಿನ ಬಟನ್ ಒತ್ತಿ.",textEn:"On the bus phone, tap the button below.",
    action:<a className={s.download} href={apk} download><span aria-hidden="true">📲</span><span className={s.label}><Both kn="NEXUS Driver ಡೌನ್‌ಲೋಡ್ ಮಾಡಿ" en="Download NEXUS Driver"/></span></a>},
  {icon:"🛡",kn:"ಇನ್‌ಸ್ಟಾಲ್‌ಗೆ ಅನುಮತಿ ಕೊಡಿ",en:"Allow the install",
    textKn:"ಫೋನ್ ಕೇಳಿದರೆ, ನಿಮ್ಮ ಬ್ರೌಸರ್‌ಗೆ “Install unknown apps” ಅನುಮತಿಸಿ. ನಂತರ “Install” ಒತ್ತಿ.",
    textEn:"If Android asks, allow “Install unknown apps” for your browser. Then tap “Install”."},
  {icon:"🔑",kn:"ಆ್ಯಪ್ ತೆರೆದು ಕೋಡ್ ಹಾಕಿ",en:"Open the app and enter the code",
    textKn:"NEXUS Driver ತೆರೆಯಿರಿ. ಸಾರಿಗೆ ಕಚೇರಿ ಕೊಟ್ಟ ಜೋಡಣೆ ಕೋಡ್ ಹಾಕಿ. ನಂತರ ನಿಮ್ಮ 4 ಅಂಕಿಯ PIN ಹಾಕಿ.",
    textEn:"Open NEXUS Driver. Enter the setup code from the transport office, then your 4-digit PIN."},
  {icon:"📍",kn:"ಸ್ಥಳ: “ಯಾವಾಗಲೂ” ಅನುಮತಿಸಿ",en:"Location: allow “All the time”",
    textKn:"ಸ್ಥಳ ಕೇಳಿದಾಗ “ಯಾವಾಗಲೂ ಅನುಮತಿಸಿ” (Allow all the time) ಆರಿಸಿ. ನೋಟಿಫಿಕೇಶನ್‌ಗೂ “ಅನುಮತಿಸಿ” ಒತ್ತಿ.",
    textEn:"When it asks for location, choose “Allow all the time”. Allow notifications too."},
  {icon:"🔋",kn:"ಬ್ಯಾಟರಿ ಉಳಿತಾಯ ಆಫ್ ಮಾಡಿ",en:"Turn off battery saving",
    textKn:"ಆ್ಯಪ್‌ನಲ್ಲಿ “ಬ್ಯಾಟರಿ ಅನುಮತಿಸಿ” ಒತ್ತಿ, ನಂತರ “Allow” ಒತ್ತಿ. ಆಗ ಫೋನ್ ಈ ಆ್ಯಪ್ ಅನ್ನು ನಿಲ್ಲಿಸುವುದಿಲ್ಲ.",
    textEn:"In the app tap “Allow battery”, then “Allow”. Then the phone will not stop NEXUS Driver."},
  {icon:"🚌",kn:"ಪ್ರತಿ ಪ್ರಯಾಣದ ಮೊದಲು",en:"Before every trip",
    textKn:"ಫೋನ್ ಚಾರ್ಜ್‌ಗೆ ಹಾಕಿ. “ಪ್ರಯಾಣ ಆರಂಭಿಸಿ” ಒತ್ತಿ. ನಂತರ ಪರದೆ ಲಾಕ್ ಮಾಡಬಹುದು. ಮೇಲೆ “ಬಸ್ ಸ್ಥಳ ಕಳುಹಿಸಲಾಗುತ್ತಿದೆ” ಎಂದು ಕಾಣುತ್ತಿದ್ದರೆ ಸರಿ.",
    textEn:"Put the phone on charge. Tap “Start trip”. You can then lock the screen. The notification “Sending bus location” shows it is working."},
];
const trouble:[string,string][]=[
  ["ಆ್ಯಪ್ ತೆರೆಯಿರಿ. ಕೆಂಪು “ಕಳುಹಿಸುತ್ತಿಲ್ಲ” ಕಂಡರೆ ಕೆಳಗಿನವು ನೋಡಿ.","Open the app. If it shows red “Not sending”, check these."],
  ["ಮೊಬೈಲ್ ಡೇಟಾ ಆನ್ ಇದೆಯೇ?","Is mobile data on?"],
  ["ಸ್ಥಳ (GPS) ಆನ್ ಇದೆಯೇ?","Is location (GPS) on?"],
  ["ಫೋನ್ ಚಾರ್ಜ್‌ನಲ್ಲಿ ಇದೆಯೇ?","Is the phone charging?"],
  ["ಫೋನ್ ಮತ್ತೆ ಆನ್ ಮಾಡಿದರೆ, ಆ್ಯಪ್ ಒಮ್ಮೆ ತೆರೆಯಿರಿ.","If the phone was switched off and on, open the app once."],
  ["ಆಗಲೂ ಆಗದಿದ್ದರೆ, ಬಸ್ ಸುರಕ್ಷಿತವಾಗಿ ನಿಲ್ಲಿಸಿ ಸಾರಿಗೆ ಕಚೇರಿಗೆ ಕರೆ ಮಾಡಿ.","Still not working? Stop the bus safely and call the transport office."],
];

export default function DriverGetApp(){
  return <main className={s.page} lang="kn-IN" id="main">
    <header className={s.head}>
      <p className={s.kicker}>NEXUS Driver</p>
      <h1 className={s.title}><Both kn="ಬಸ್ ಫೋನ್‌ಗೆ ಆ್ಯಪ್ ಹಾಕಿ" en="Driver app download and guide"/></h1>
      <p className={s.intro}><Both kn="ಈ ಆ್ಯಪ್ ಇದ್ದರೆ, ಪರದೆ ಆಫ್ ಆದರೂ ಬಸ್ ಸ್ಥಳ ವಿದ್ಯಾರ್ಥಿಗಳಿಗೆ ಮತ್ತು ಕಚೇರಿಗೆ ಹೋಗುತ್ತದೆ. ಆಂಡ್ರಾಯ್ಡ್ ಫೋನ್‌ಗೆ ಮಾತ್ರ."
        en="With this app the bus location keeps reaching students and the office, even with the screen off. Android phones only."/></p>
    </header>
    <ol className={s.steps}>{steps.map((step,i)=><li key={step.en} className={s.step}>
      <span className={s.number} aria-hidden="true">{i+1}</span>
      <div className={s.body}>
        <h2 className={s.stepTitle}><span className={s.icon} aria-hidden="true">{step.icon}</span><span className={s.label}><Both kn={step.kn} en={step.en}/></span></h2>
        <p className={s.text}><Both kn={step.textKn} en={step.textEn}/></p>
        {step.action}
      </div>
    </li>)}</ol>
    <section className={s.trouble} aria-labelledby="driver-trouble">
      <h2 id="driver-trouble" className={s.stepTitle}><span className={s.icon} aria-hidden="true">⚠</span><span className={s.label}><Both kn="ಸ್ಥಳ ಹೋಗುವುದು ನಿಂತರೆ" en="If it stops sending"/></span></h2>
      <ul className={s.list}>{trouble.map(([kn,en])=><li key={en}><Both kn={kn} en={en}/></li>)}</ul>
    </section>
    <p className={s.foot}><a className={s.link} href="/driver"><Both kn="ಈ ಬ್ರೌಸರ್‌ನಲ್ಲೇ NEXUS Driver ತೆರೆಯಿರಿ" en="Open NEXUS Driver in this browser"/></a></p>
  </main>;
}
