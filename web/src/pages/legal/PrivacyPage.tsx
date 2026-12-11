import './LegalPage.css'

export default function PrivacyPage() {

  return (
    <main className="public-light-page legal-page">
      <article className="legal-page__content prose prose-slate mx-auto max-w-3xl px-4 py-12">
      <p className="text-sm font-semibold uppercase tracking-wide text-violet-600">
        Legal
      </p>

      <h1 className="mb-2 text-3xl font-bold">Privacy Policy</h1>

      <p className="mb-8 text-sm legal-page__secondary">Last updated: 11 December 2026</p>

      <p className="text-sm legal-page__secondary">
        This Privacy Policy explains how <strong>Sedifex — Inventory &amp; POS</strong>
        ("Sedifex", "we", "us", or "our") collects, uses and protects information
        in connection with the Sedifex app and related services available at
        <code> https://sedifex.com</code>. Sedifex is owned and operated by
        <strong> Learn Language Education Academy</strong>.
      </p>

      <p className="mt-4 rounded-md bg-slate-50 p-3 text-xs legal-page__secondary">
        This policy also covers the Sedifex Business integration in ChatGPT and customer bookings made through Sedifex or participating businesses.
      </p>

      {/* ------------------------- SECTION 1 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">1. Who this policy applies to</h2>
        <p>
          This policy covers merchants, store owners, team members and any users
          who create or access a Sedifex workspace, as well as visitors to our
          websites (including subdomains such as <code>stores.sedifex.com</code>{" "}
          and <code>blog.sedifex.com</code>), booking customers (including on <code>book.sedifex.com</code> and participating business websites), and customers and merchants using Sedifex Business in ChatGPT.
        </p>
      </section>

      {/* ------------------------- SECTION 2 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">2. Information we collect</h2>
        <p>We collect the following types of information:</p>

        <ul>
          <li>
            <strong>Account information</strong> – name, email address, business
            name, phone number, password hash, and billing details.
          </li>
          <li>
            <strong>Business information</strong> – store profile, opening hours,
            products, sales activity and team accounts.
          </li>
          <li>
            <strong>Booking customer information</strong> – name, email address, phone number,
            selected business and service, booking reference, date, time and timezone,
            quantity, booking and payment status, optional notes and cancellation or
            rescheduling requests. We receive this information from customers, merchants,
            connected booking websites and the Sedifex Business integration in ChatGPT.
            Notes are optional; provide only information needed for the appointment.
            Do not include passwords, card details, medical information or other sensitive
            personal information in notes.
          </li>
          <li>
            <strong>ChatGPT connection information</strong> – account identifiers,
            authorized OAuth scopes, authorization session and token records, booking
            ownership links, request identifiers and information used to prevent
            duplicate requests and abuse.
          </li>
          <li>
            <strong>Payment information</strong> – handled by third-party
            processors such as Paystack. We do not store full card numbers.
          </li>
          <li>
            <strong>Usage information</strong> – device, browser, pages visited,
            approximate location, and in-app actions.
          </li>
          <li>
            <strong>Public page social content</strong> – if you enable a public
            Sedifex page and connect social channels, we may display selected
            TikTok and YouTube content on that public page.
          </li>
          <li>
            <strong>Support information</strong> – messages and attachments sent
            through support channels.
          </li>
        </ul>
      </section>

      {/* ------------------------- SECTION 3 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">3. How we use information</h2>
        <p>We use your information to:</p>

        <ul>
          <li>Provide, maintain and improve the Sedifex platform.</li>
          <li>Manage workspaces, accounts and permissions.</li>
          <li>
            Use booking customer contact details to create and identify appointments,
            send confirmations, reminders and updates, manage cancellations and
            rescheduling, and resolve booking or payment issues. Optional notes
            communicate relevant appointment requirements to the selected business.
          </li>
          <li>
            Authenticate ChatGPT users, enforce store and booking access permissions,
            prevent duplicate actions and protect the integration from misuse.
          </li>
          <li>Process subscription payments and send billing notices.</li>
          <li>Secure the platform and detect abuse.</li>
          <li>Send product updates and support communications.</li>
          <li>
            Produce aggregated insights that do not identify individual customers.
          </li>
        </ul>
      </section>

      {/* ------------------------- SECTION 4 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">4. Legal bases (for EEA/UK users)</h2>
        <ul>
          <li>
            <strong>Contract</strong> – to deliver the service you subscribed to.
          </li>
          <li>
            <strong>Legitimate interests</strong> – security, improvements,
            communication.
          </li>
          <li>
            <strong>Consent</strong> – optional communications or cookies.
          </li>
          <li>
            <strong>Legal obligation</strong> – compliance with tax and regulatory
            requirements.
          </li>
        </ul>
      </section>

      {/* ------------------------- SECTION 5 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">5. How we share information</h2>
        <p>We do not sell personal data. We share data only with:</p>

        <ul>
          <li>
            <strong>Service providers</strong> – hosting, payments, email,
            analytics.
          </li>
          <li>
            <strong>Team members you invite</strong> – according to permissions.
          </li>
          <li>
            <strong>Booking merchants and authorized staff</strong> – the business
            receiving or managing a booking can access its customers’ names, email
            addresses, phone numbers, appointment details and optional notes in
            Sedifex according to workspace permissions. These details are not published
            in the public booking directory or intended for unrelated merchants.
          </li>
          <li>
            <strong>Booking service providers</strong> – cloud hosting and database
            providers, payment processors, email or SMS delivery services and merchant-
            configured integrations (such as Google Sheets through Apps Script) may
            receive booking information needed for the enabled service and may hold
            copies. Authorized Sedifex support and administration personnel may access
            information as needed for support, security or operation of the service.
          </li>
          <li>
            <strong>OpenAI / ChatGPT</strong> – when you connect Sedifex Business
            and request a tool action, information needed for that action is exchanged
            with ChatGPT. The <code>list_store_bookings</code> tool returns booking
            customers’ names, email addresses and phone numbers to authenticated
            merchants who own the selected store, along with appointment and
            payment-status information. It requires the merchant-bookings:read
            permission. The <code>get_store_booking</code> tool also returns contact
            details for an individual booking in the merchant’s own store. Booking
            creation sends the customer’s supplied contact details and optional notes
            to Sedifex. Customer booking access through ChatGPT is limited to the
            connected customer’s own ChatGPT-created bookings. OpenAI processes
            information exchanged with ChatGPT under its own
            {' '}<a href="https://openai.com/policies/privacy-policy/">privacy policy</a>{' '}
            and applicable account settings.
          </li>
          <li>
            <strong>Legal authorities</strong> – where required by law.</li>
          <li>
            <strong>Business transfers</strong> – during mergers or acquisitions.
          </li>
        </ul>
      </section>

      {/* ------------------------- SECTION 6 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">6. Data storage and retention</h2>
        <ul>
          <li>We store data in secure cloud infrastructure.</li>
          <li>
            Account and business records are retained while the account is active
            and afterwards where necessary for outstanding obligations, disputes or
            legal requirements.
          </li>
          <li>
            Booking customers’ names, email addresses, phone numbers, optional notes
            and appointment details are retained from booking creation through
            completion or cancellation and remain in booking history until the
            relevant records are deleted or a verified deletion request is fulfilled.
            Completion or cancellation does not automatically erase these records.
            There is currently no fixed automatic expiry period for booking contact
            details or notes; without deletion they may remain in booking history
            indefinitely. Records needed for outstanding payments, disputes or legal
            recordkeeping may be retained until the applicable obligation ends.
          </li>
          <li>
            ChatGPT access tokens expire after 15 minutes and authorization sessions
            have a maximum duration of 30 days. Expiration or revocation ends
            authorization, not the booking history. Credential expiry is distinct
            from physical deletion of connection, booking identity and request
            records, which currently have no guaranteed fixed automatic deletion interval.
          </li>
          <li>
            On a verified deletion request, we review relevant booking records
            (including store records and central copies), contact details and notes,
            and remove or anonymise information that no longer needs to be retained.
            Copies held by merchants, their configured integrations or independent
            service providers may require a separate request to those recipients.
          </li>
        </ul>
      </section>

      {/* ------------------------- SECTION 7 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">
          7. Security and merchant responsibilities
        </h2>
        <p>
          We use encryption, access controls and monitoring to protect your data.
          No online service is 100% secure, but we actively work to safeguard your
          information.
        </p>
        <p className="mt-3">
          Merchants must keep passwords secure, avoid account sharing and review
          workspace permissions regularly.
        </p>
      </section>

      {/* ------------------------- SECTION 8 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">8. Your rights</h2>
        <p>You may:</p>
        <ul>
          <li>Update account info inside the app.</li>
          <li>
            Request access to, correction or deletion of booking contact details
            and optional notes by contacting the booking business or
            {' '}<a href="mailto:info@sedifex.com">info@sedifex.com</a>.
            Include your booking reference and business name if available, but
            do not send passwords or card details. We may verify your identity
            and coordinate with the merchant before acting on the request.
          </li>
          <li>
            Leave optional booking notes blank. Merchants can review their bookings
            and delete eligible records in the dashboard, subject to payment and
            recordkeeping restrictions.
          </li>
          <li>
            Disconnect Sedifex Business in ChatGPT to stop future access through
            that connection. You may also request revocation of the Sedifex
            authorization through support. Disconnecting does not delete existing
            bookings or information already exchanged with ChatGPT; use the relevant
            deletion controls or contact the relevant provider for those records.
          </li>
          <li>Unsubscribe from marketing emails.</li>
          <li>
            Contact us to request correction or deletion of data you cannot manage
            yourself.
          </li>
        </ul>
      </section>

      {/* ------------------------- SECTION 9 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">9. Children’s data</h2>
        <p>
          Sedifex is for businesses and not for children under 16. If a child’s data
          is detected, please contact us for removal.
        </p>
      </section>

      {/* ------------------------- SECTION 10 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">10. Changes to this policy</h2>
        <p>
          Updates may occur due to product or legal changes. The "Last updated" date
          will always reflect the latest version.
        </p>
      </section>

      {/* ------------------------- SECTION 11 ------------------------- */}
      <section className="mt-8">
        <h2 className="text-xl font-semibold">11. Contact us</h2>

        <ul>
          <li>
            <strong>Email:</strong>{" "}
            <a href="mailto:info@sedifex.com">info@sedifex.com</a>
          </li>
          <li>
            <strong>Business name:</strong> Learn Language Education Academy
          </li>
          <li>
            <strong>Product:</strong> Sedifex (built by Felix Asadu)
          </li>
        </ul>
      </section>
      </article>
    </main>
  );
}
