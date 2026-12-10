# Night Watch

**Night Watch** is a backend API service developed for the **Byte City Bank challenge at RUET CSE Fest 2K27**. The system is designed to process banking events, evaluate fraud-detection rules, manage account sessions, and return deterministic decisions through a REST API.

## Tech Stack

- **Runtime:** Node.js
- **Backend Framework:** Express.js
- **Database:** PostgreSQL (Neon)
- **Database Driver:** pg
- **Testing:** Jest + Supertest
- **Environment Configuration:** dotenv
- **Version Control:** Git & GitHub

## Core Requirements

The service is being developed according to the official Night Watch problem statement and rule-language specification.

- `GET /health` — Service health check.
- `POST /decide` — Banking event processing and decision endpoint.
- Session-based event processing.
- Event sequencing and duplicate handling.
- English-language fraud rule compilation and evaluation.
- Account balance and transaction management.
- Transaction holds and account freezing.
- Deterministic decision responses.
- Concurrent session support.
- Specification-compliant JSON responses and error handling.

## Project Structure

```text
night-watch/
├── src/
│   ├── app.js
│   ├── server.js
│   ├── config/
│   ├── controllers/
│   ├── middleware/
│   ├── routes/
│   ├── modules/
│   │   ├── sessions/
│   │   ├── events/
│   │   ├── rules/
│   │   ├── banking/
│   │   └── decisions/
│   ├── database/
│   └── utils/
│
├── tests/
│   ├── unit/
│   ├── integration/
│   └── fixtures/
│
├── .env.example
├── package.json
└── README.md
```

## Getting Started

### Prerequisites

- Node.js 22 or later
- npm
- PostgreSQL database or Neon PostgreSQL account

### 1. Clone the Repository

```bash
git clone YOUR_REPOSITORY_URL
cd night-watch
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables

Create a `.env` file in the project root:

```env
PORT=3000
NODE_ENV=development
DATABASE_URL=your_postgresql_connection_string
```

Replace the database connection string with your PostgreSQL or Neon connection string.

**Important:** Never commit your `.env` file or expose database credentials.

### 4. Set Up the Database

Apply the SQL schema provided in:

```text
src/database/schema.sql
```

Ensure that your database is accessible through the configured `DATABASE_URL`.

### 5. Run the Development Server

```bash
npm run dev
```

The application will run at:

```text
http://localhost:3000
```

## API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| GET | `/health` | Checks API and database health |
| POST | `/decide` | Processes banking events and returns decisions |

### Health Check

**Request**

```http
GET /health
```

**Expected Response**

```json
{
  "status": "ok"
}
```

### Decision Endpoint

**Request**

```http
POST /decide
Content-Type: application/json
```

Accepts banking event payloads according to the official Night Watch request schema.

The response contains the decision, reason codes, matched rules, actions, and other applicable transaction details.

## Testing

Run the complete Jest test suite:

```bash
npm test -- --runInBand
```

Run an individual test file:

```bash
npx jest tests/unit/decision.test.js --runInBand
```

The official practice dataset is available in:

```text
tests/fixtures/night-0.json
```

## Deployment Requirements

The application must be deployed to a publicly accessible hosting provider with HTTPS.

Deployment requirements:

- A public HTTPS API base URL.
- `GET /health` must return HTTP 200.
- Localhost is not accepted for grading.
- Temporary or expiring tunnels are not accepted.
- The service must remain online during automated grading.
- The deployed service must remain unchanged after the submission deadline, according to the organizer's instructions.

## Hackathon Submission

The required submission includes:

1. **API Base URL:** Public HTTPS URL of the deployed service.
2. **GitHub Repository:** Repository link, following the organizer's privacy and publication deadlines.
3. **Explanation Video:** A short video explaining the architecture, implementation, and solution.

## AI Tools Used

The following AI tools assisted during development:

- **ChatGPT (OpenAI):** Code assistance, debugging, technical guidance, problem analysis, and documentation.
- **Google Antigravity:** AI-assisted coding, development workflow, and code assistance.

All team members are responsible for understanding the implementation and being able to explain the submitted solution.

## Project Status

Development is based on the official Night Watch problem statement, rule-language specification, and practice dataset.

Features should be considered complete only after implementation and verification against the relevant requirements and test cases.

## Challenge Information

**Challenge:** Byte City Bank — Night Watch  
**Event:** RUET CSE Fest 2K27  
**Project Type:** Backend API / Fraud Detection Rule Engine

---

**Built for Byte City Bank.**  
**Wanted Level: Shipped.**