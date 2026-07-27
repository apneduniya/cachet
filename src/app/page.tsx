import { redirect } from "next/navigation";

export default function Home() {
  // proxy.ts gates /events for organizer sessions, so an unauthenticated
  // visitor lands on /login automatically from here.
  redirect("/events");
}
