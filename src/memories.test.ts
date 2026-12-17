import {it, expect} from "vitest";
import {rememberDate, type Calendar} from "./memories";

it("keeps the last post per local anniversary, with bounded exact preview and saved links",()=>{
  const calendar:Calendar=new Map();
  const now=new Date(2026,1,1);
  const add=(year:number,hour:number)=>rememberDate(calendar,new Date(year,0,1,hour).getTime()/1000,year,now);
  for(let year=2028;year>=2000;year--) add(year,0);
  rememberDate(calendar,null,1,now);
  rememberDate(calendar,new Date(2025,0,1,23).getTime()/1000,{batch:3,row:0},now);
  add(2025,1);
  expect(calendar.size).toBe(1);
  expect(calendar.get(101)?.map(item=>item.location)).toEqual([{batch:3,row:0},2024,2023,2022,2021,2020]);
  rememberDate(calendar,new Date(2024,1,29).getTime()/1000,0,now);
  expect(calendar.get(229)?.[0]?.location).toBe(0);
});
