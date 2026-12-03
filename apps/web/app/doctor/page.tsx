/**
 * `/doctor` — a seller pastes the address of its paid route and gets a list of what a buyer would trip over.
 */
import { DoctorForm } from "./doctor-form";

export const metadata = { title: "Seller doctor — Pactwright Studio" };

export default function DoctorPage() {
  return (
    <main className="shell">
      <article className="panel panel--head board">
        <h1>Seller doctor</h1>
        <p className="prose">
          Check a seller endpoint before buyers do. Give the address of a route protected by a pact, and Studio calls it
          the way a buyer&apos;s agent would: it reads the payment terms, checks each one, and asks the named verifier who it is.
        </p>
        <DoctorForm />
      </article>
    </main>
  );
}
