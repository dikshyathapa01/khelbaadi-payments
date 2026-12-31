# Task 4: Online Payments with Webhooks and Refunds

```text
Customer <--> Khelbaadi Shop <--> Kaudi Pay
   hold     POST /api/holds
   checkout POST /api/holds/:id/checkout
            POST /v1/orders ------------>
   pay <---- hosted checkout ---------
   return   GET /pay/return ----------> GET /v1/payments/:id
   webhook  <---------- signed payment/refund webhook
```

## Run

```powershell
npm test
npm run scenarios
npm run reconcile -- --sample
npm run reconcile
npm start
```

Use Node.js 22.13 or newer. The project uses built-in modules and `node:sqlite` only.
