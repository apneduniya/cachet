import { redirect } from "next/navigation";

export default function Home() {
  // proxy.ts gates /orgs for any session, so an unauthenticated visitor
  // lands on /login automatically from here.
  redirect("/orgs");
}
