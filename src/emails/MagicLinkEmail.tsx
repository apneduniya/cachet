interface MagicLinkEmailProps {
  loginUrl: string;
  expiresInMinutes: number;
}

const wrapper: React.CSSProperties = {
  fontFamily: "Helvetica, Arial, sans-serif",
  backgroundColor: "#f5f5f5",
  padding: "32px 0",
};

const card: React.CSSProperties = {
  maxWidth: 480,
  margin: "0 auto",
  backgroundColor: "#ffffff",
  borderRadius: 8,
  padding: 32,
};

const button: React.CSSProperties = {
  display: "inline-block",
  backgroundColor: "#111827",
  color: "#ffffff",
  textDecoration: "none",
  padding: "12px 20px",
  borderRadius: 6,
  fontWeight: 600,
  marginTop: 16,
};

export function MagicLinkEmail({ loginUrl, expiresInMinutes }: MagicLinkEmailProps) {
  return (
    <table role="presentation" width="100%" style={wrapper} cellPadding={0} cellSpacing={0}>
      <tbody>
        <tr>
          <td>
            <table role="presentation" style={card} cellPadding={0} cellSpacing={0}>
              <tbody>
                <tr>
                  <td>
                    <p style={{ fontSize: 16, color: "#111827" }}>Here&rsquo;s your sign-in link.</p>
                    <a href={loginUrl} style={button}>
                      Sign in to Cachet
                    </a>
                    <p style={{ fontSize: 13, color: "#6b7280", marginTop: 24 }}>
                      {/* Single template literal -- see CertificateDeliveredEmail.tsx for why. */}
                      {`This link expires in ${expiresInMinutes} minutes and works once. If you didn't request it, ignore this email.`}
                    </p>
                  </td>
                </tr>
              </tbody>
            </table>
          </td>
        </tr>
      </tbody>
    </table>
  );
}
