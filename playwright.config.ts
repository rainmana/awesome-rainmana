import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
export default defineConfig({
  testDir:'./tests/browser',fullyParallel:false,workers:1,retries:0,timeout:30000,
  reporter:[['list'],['json',{outputFile:'.artifacts/browser-results.json'}]],
  use:{baseURL:'http://127.0.0.1:3000',headless:true,viewport:{width:1440,height:1000},trace:'retain-on-failure',
    launchOptions:{...(existsSync('/usr/bin/chromium')&&!process.env.CI?{executablePath:'/usr/bin/chromium'}:{})}},
  webServer:{command:'npm run web:sample:build && npm run web:sample:preview',url:'http://127.0.0.1:3000/open-source/',reuseExistingServer:false,timeout:90000},
});
