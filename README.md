<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Project setup

```bash
$ npm install
```

## Email delivery (OTP and login codes)

Verification and login codes are sent through Resend. Resend accounts have a
daily sending quota, so an exhausted quota would previously make the API reply
"OTP sent" without delivering anything.

- OTP/login endpoints now return **503** when no provider accepts the message,
  instead of a false success.
- Optional fallback: set `BREVO_API_KEY` (and `BREVO_SENDER_EMAIL`) in `.env` to
  automatically retry through Brevo when Resend fails or is rate-limited.
- `EMAIL_FROM` must use a domain verified in Resend, and `EMAIL_REPLY_TO`
  defaults to `support@medlabconvo.com`.

## Manual student verification (admin)

Student applications are reviewed manually. The admin dashboard is the normal
review surface, but the same actions can be performed directly against the
backend with an admin JWT:

```bash
# List pending applications
curl -H "Authorization: Bearer <admin-jwt>" \
  https://api-interntional.medlabconvo.com/api/v1/users/pending

# Inspect one applicant (includes verificationFileUrl and document type)
curl -H "Authorization: Bearer <admin-jwt>" \
  https://api-interntional.medlabconvo.com/api/v1/users/<userId>

# Approve — sends the approval email
curl -X PATCH -H "Authorization: Bearer <admin-jwt>" \
  https://api-interntional.medlabconvo.com/api/v1/users/<userId>/approve

# Resend the approval email (for example, if the provider was temporarily down)
curl -X POST -H "Authorization: Bearer <admin-jwt>" \
  https://api-interntional.medlabconvo.com/api/v1/users/<userId>/resend-approval

# Reject — optional reviewer note is included in the email
curl -X PATCH -H "Authorization: Bearer <admin-jwt>" \
  -H "Content-Type: application/json" \
  -d '{"reason":"The uploaded document is not readable."}' \
  https://api-interntional.medlabconvo.com/api/v1/users/<userId>/reject
```

UniVerse applicants can submit a school ID card, current school-fees receipt,
online course registration form, admission letter, or another school document.
InternTional applicants can submit an internship posting letter, provisional
licence, degree/attestation, hospital/lab ID, or another professional document.

Applicants on **both** platforms are **not** asked to pay for a subscription
until their document has been approved; after approval they sign in and choose
a plan from the Subscription page.

## UniVerse university/programme catalogue

Universities and programmes are managed from **Admin → Universities / Programs**.
The university picker is searchable.

A programme can be created for one university, or marked **“Applies to all
universities”**. A global programme is stored once (`appliesToAllUniversities:
true`) and appears exactly once for every university, so a programme such as
BMLS does not need 300 duplicate rows. The API accepts a global programme during
registration and validates it without a university mismatch.

## Remembered login devices

Members can tick **“Remember this device”** during login or OTP verification.
After a valid OTP, the API issues a 30-day opaque device token; only its SHA-256
hash is stored. A later login with that token and a correct password skips the
email OTP. Tokens are revoked on logout, on password reset, and via:

```http
POST /api/v1/auth/login/revoke-device
{ "deviceToken": "..." }
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
