import { driverHome, leaderHome, teacherHome, transportHome, type HomeOptions } from "./home-staff";
import { studentHome } from "./home-student";
import type { HomeView } from "./home-view";
import type { Scope } from "./scope";

/** The home of the person's current role. Each role's function reads only what that role may see and answers null to every other role. */
export async function homeView(scope: Scope, timezone: string, options: HomeOptions = {}): Promise<HomeView> {
  const view = scope.role === "student" ? studentHome(scope, timezone, options) : scope.role === "faculty" ? teacherHome(scope, timezone, options)
    : scope.role === "transport" ? transportHome(scope, options) : scope.role === "driver" ? driverHome(scope, timezone, options) : leaderHome(scope, options);
  return (await view)!;
}
