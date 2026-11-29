import {test} from "node:test";
import assert from "node:assert/strict";
import {compareRoutePlans} from "../lib/transport/route-comparison";

// covers: TO-015
test("a cheaper route is not eligible when peak demand exceeds permitted capacity",()=>{
  const current={distanceKm:21,costPerKm:20,otherCost:80,seats:36,permitted:42};
  const alternative={distanceKm:16,costPerKm:20,otherCost:30,seats:25,permitted:28};
  const result=compareRoutePlans(35,3,current,alternative);
  assert.deepEqual(result,{
    current:{cost:150000,additionalLegalSpace:7,seatShortfall:0,withinCapacity:true},
    alternative:{cost:105000,additionalLegalSpace:-7,seatShortfall:10,withinCapacity:false},
    costDifference:-45000,
  });
  assert.equal(compareRoutePlans(35,3,current,{...alternative,permitted:24}),null);
  assert.equal(compareRoutePlans(35,3,current,{...alternative,distanceKm:NaN}),null);
});
