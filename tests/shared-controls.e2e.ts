import { expect,test } from "@playwright/test";
import {demoEmail,demoPassword} from "../scripts/fixtures";
import { toStep } from "./support/size";

test("shared controls are readable and keyboard-operable on five fictional role entry points",async ({browser})=>{
  const roles=[
    {name:"student",heading:"Good to see you, Asha."},{name:"faculty",heading:"Good to see you, Riya."},
    {name:"hod",heading:"Good to see you, Dev."},{name:"admin",heading:"Good to see you, Mira."},{name:"principal",heading:"Good to see you, Leela."},
  ];
  for (const [index,{name,heading}] of roles.entries()){
    const context=await browser.newContext({baseURL:"http://127.0.0.1:3000",viewport:{width:320,height:844},
      colorScheme:index%2 ? "dark":"light",reducedMotion:"reduce",extraHTTPHeaders:{"x-forwarded-for":`198.19.211.${index+9}`}});
    try{
      const page=await context.newPage();
      await page.goto("/login");
      const signIn=page.getByRole("button",{name:"Sign in"});
      await expect.poll(async()=>toStep((await signIn.boundingBox())?.height??0)).toBeGreaterThanOrEqual(44);
      await page.getByLabel("Email").fill(demoEmail(name));
      await page.getByLabel("Password").fill(demoPassword);
      await signIn.press("Enter");
      await expect(page.getByRole("heading",{name:heading,exact:true})).toBeVisible();
      const account=page.getByRole("button", { name: "Your account" });
      await account.focus();
      await expect(account).toBeFocused();
      expect(await account.evaluate(button=>{
        const css=getComputedStyle(button);return css.outlineStyle==="solid" && parseFloat(css.outlineWidth)>=2;
      })).toBe(true);
      for(const width of [320,1440]){
        await page.setViewportSize({width,height:844});
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      }
    }finally{await context.close();}
  }
});
