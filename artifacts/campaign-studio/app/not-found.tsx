import Link from "next/link";

export default function NotFound() {
  return (
    <main className="shell" style={{ paddingTop: 80 }}>
      <div className="eyebrow">404</div>
      <h1 className="display">Такой страницы <em>нет</em>.</h1>
      <Link href="/" className="btn">На главную</Link>
    </main>
  );
}
