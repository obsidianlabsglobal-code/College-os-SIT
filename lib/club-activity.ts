export const clubActivities = ["general","performance","production","sports","service"] as const;
export type ClubActivity = typeof clubActivities[number];
export const clubActivityLabels: Record<ClubActivity,string> = {
  general:"General activity", performance:"Cultural performance", production:"Creative production", sports:"Sports activity", service:"Community service",
};
export function activitiesForCategory(category: string): ClubActivity[] {
  return category === "creative" ? ["general","performance","production"] : category === "sports" ? ["general","sports"] : category === "service" ? ["general","service"] : ["general"];
}
