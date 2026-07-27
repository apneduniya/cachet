interface OrgInviteEmailProps {
  organizationName: string;
  role: "member" | "organizer";
  acceptUrl: string;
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

export function OrgInviteEmail({ organizationName, role, acceptUrl }: OrgInviteEmailProps) {
  return (
    <table role="presentation" width="100%" style={wrapper} cellPadding={0} cellSpacing={0}>
      <tbody>
        <tr>
          <td>
            <table role="presentation" style={card} cellPadding={0} cellSpacing={0}>
              <tbody>
                <tr>
                  <td>
                    <p style={{ fontSize: 16, color: "#111827" }}>
                      {/* Single template literal -- see CertificateDeliveredEmail.tsx for why. organizationName is user-supplied at org-creation time, rendered through react-email's auto-escaping, same reasoning as DryRunReviewEmail.tsx for participant names. */}
                      {`You've been invited to join ${organizationName} on Cachet as ${role === "organizer" ? "an organizer" : "a member"}.`}
                    </p>
                    <a href={acceptUrl} style={button}>
                      View invitation
                    </a>
                    <p style={{ fontSize: 13, color: "#6b7280", marginTop: 24 }}>
                      This link expires in 7 days. If you weren&rsquo;t expecting this, you can ignore this email.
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
